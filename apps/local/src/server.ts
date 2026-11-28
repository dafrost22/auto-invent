import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  EventsApiError,
  EventsClient,
  computeSync,
  normalizeCatalog,
  parseIcsEvent,
  vocabulary,
  zonedToEpoch,
  type BulkResult,
  type Profile,
  type Schedule,
  type SyncOptions,
  type WeekPlan,
  type World,
} from '@auto-invent/core';
import type { Auth } from './auth';
import { isSyncEntry, optionTitle, personalTimeEntries, whereOf, withRoom, type PersonalTime, type PersonalTimeInput } from '@auto-invent/core';
import type { AttendeeMemory } from './agent/memory';
import type { Concierge } from './agent/concierge';
import type { CatalogService } from './catalog-service';
import { EVENT_ID, WEB_DIST, type Mode } from './config';
import { loadDemoPersonas } from './data';
import type { EventsMcp } from './events-mcp';
import type { ScheduleGateway } from './schedule-gateway';
import { awsFootprint } from './footprint';
import type { Hub } from './hub';
import type { Llm } from './llm';
import type { SeatWatcher } from './seat-watcher';
import type { Store } from './store';

export type AppDeps = {
  mode: Mode;
  port: number;
  store: Store;
  auth: Auth;
  client: EventsClient;
  catalog: CatalogService;
  llm: Llm;
  hub: Hub;
  watcher: SeatWatcher;
  mcp: EventsMcp;
  gateway: ScheduleGateway;
  world: World;
  memory: AttendeeMemory;
  concierge: Concierge;
};

/** Persisted UI state (profile, request, plan, notes, check-offs). Stored in ~/.auto-invent/state.json. */
type AppState = {
  managedFavorites?: string[];
  demoSchedule?: Schedule;
  watched?: string[];
  [k: string]: unknown;
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

export function createApp(d: AppDeps): Hono {
  const app = new Hono();
  const allowedHosts = new Set([`localhost:${d.port}`, `127.0.0.1:${d.port}`]);

  // Only answer requests addressed to this loopback app (blocks DNS rebinding), and require
  // a custom header on anything that changes state (forces a CORS preflight we never grant).
  app.use('*', async (c, next) => {
    if (!allowedHosts.has(c.req.header('host') ?? '')) return c.text('Forbidden host', 403);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return c.text('Forbidden origin', 403);
      if (c.req.header('x-auto-invent') !== '1') return c.text('Missing header', 403);
    }
    await next();
  });

  const stateFile = d.mode === 'demo' ? 'demo-state.json' : 'state.json';
  const state = async () => (await d.store.read<AppState>(stateFile)) ?? {};
  /** Merge a patch into saved state; serialized so concurrent saves never lose updates. */
  const patchState = (patch: AppState) => d.store.update<AppState>(stateFile, (prev) => ({ ...(prev ?? {}), ...patch }));

  // ------------------------------------------------------------------ status & auth
  app.get('/api/status', async (c) => {
    const snap = await d.catalog.peek().catch(() => null);
    const unmapped = snap ? normalizeCatalog(snap.sessions, d.world).unmappedVenues : [];
    return c.json({
      mode: d.mode,
      eventId: d.mode === 'demo' ? 'reinvent2026-demo' : EVENT_ID,
      auth: d.mode === 'demo' ? { signedIn: false } : d.auth.status(),
      llm: { available: d.llm.available, model: d.llm.model, reason: d.llm.reason },
      agent: { available: d.concierge.available, harness: 'Strands Agents SDK', pendingApprovals: d.concierge.pendingApprovals.length },
      catalog: snap ? { count: snap.sessions.length, fetchedAt: snap.fetchedAt, source: snap.source, unmappedVenues: unmapped } : null,
      watched: d.watcher.list().length,
    });
  });

  app.get('/auth/login', (c) => {
    if (d.mode === 'demo') return c.redirect('/');
    return c.redirect(d.auth.beginLogin(c.req.query('returnTo') ?? '/'));
  });

  app.get('/callback', async (c) => {
    const code = c.req.query('code');
    const st = c.req.query('state');
    const error = c.req.query('error');
    if (error || !code || !st) return c.html(page('Sign-in didn’t complete', `The sign-in page returned: ${escapeHtml(error ?? 'no code')}. <a href="/auth/login">Try again</a>.`), 400);
    try {
      const returnTo = await d.auth.handleCallback(code, st);
      void d.catalog.get({ force: true }).catch(() => undefined);
      return c.redirect(returnTo.startsWith('/') ? returnTo : '/');
    } catch (err) {
      return c.html(page('Sign-in failed', `${escapeHtml((err as Error).message)} <a href="/auth/login">Try again</a>.`), 400);
    }
  });

  app.get('/logout', (c) => c.redirect('/'));
  app.post('/api/auth/logout', async (c) => {
    await d.mcp.close();
    return c.json(await d.auth.logout());
  });

  // ------------------------------------------------------------------ catalog & schedule
  app.get('/api/catalog', async (c) => {
    try {
      const snap = await d.catalog.get({ force: c.req.query('force') === '1', locale: c.req.query('locale') ?? 'en-US' });
      return c.json({ ...snap, demo: d.mode === 'demo' });
    } catch (err) {
      return apiError(c, err);
    }
  });

  /** One session, live (GetSession): current seats and reservability without walking the catalog. */
  app.get('/api/session/:id', async (c) => {
    if (d.mode === 'demo') {
      const s = (await d.catalog.get()).sessions.find((x) => x.sessionId === c.req.param('id'));
      return s ? c.json({ session: s }) : c.json({ error: 'not-found' }, 404);
    }
    try {
      // ?via=mcp reads through the Events MCP server (a different path when REST misbehaves).
      if (c.req.query('via') === 'mcp') {
        const r = (await d.mcp.call('GetSession', { eventId: EVENT_ID, sessionId: c.req.param('id') })) as { session?: unknown };
        return c.json({ session: r?.session ?? r, via: 'mcp' });
      }
      return c.json({ session: await d.client.getSession(EVENT_ID, c.req.param('id')) });
    } catch (err) {
      return apiError(c, err);
    }
  });

  app.get('/api/personas', async (c) => c.json(d.mode === 'demo' ? await loadDemoPersonas() : []));

  app.get('/api/schedule', async (c) => {
    if (d.mode === 'demo') return c.json((await state()).demoSchedule ?? { reserved: [], favorites: [], personalTime: [] });
    try {
      const { value, via } = await d.gateway.getSchedule();
      c.header('x-auto-invent-via', via);
      return c.json(value);
    } catch (err) {
      return apiError(c, err);
    }
  });

  app.get('/api/state', async (c) => c.json(await state()));
  app.put('/api/state', async (c) => {
    const body = (await c.req.json()) as AppState;
    const next = await patchState(body);
    if (Array.isArray(next.watched)) d.watcher.setWatched(next.watched as string[]);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ LLM helpers (optional)
  app.post('/api/profile/extract', async (c) => {
    const { text } = (await c.req.json()) as { text: string };
    if (!d.llm.available) return c.json({ error: 'llm-unavailable', reason: d.llm.reason }, 503);
    try {
      const snap = await d.catalog.get();
      const vocab = vocabulary(normalizeCatalog(snap.sessions, d.world));
      const profile = await d.llm.extractProfile(text, vocab as unknown as Record<string, string[]>);
      // Only the derived summary is remembered, never the resume text.
      if (profile.summary) await d.memory.remember('Who the attendee is', profile.summary).catch(() => undefined);
      return c.json({ profile, via: 'llm', model: d.llm.model });
    } catch (err) {
      return c.json({ error: 'llm-failed', reason: (err as Error).message }, 502);
    }
  });

  app.post('/api/rerank', async (c) => {
    if (!d.llm.available) return c.json({ hints: null });
    const { profile, candidates } = (await c.req.json()) as { profile: Profile; candidates: Array<{ id: string; title: string; abstract: string; type: string; level: string }> };
    try {
      const hints: Record<string, { score: number; why: string }> = {};
      for (let i = 0; i < candidates.length; i += 40) Object.assign(hints, await d.llm.rerank(profile, candidates.slice(i, i + 40)));
      return c.json({ hints });
    } catch (err) {
      return c.json({ hints: null, reason: (err as Error).message });
    }
  });

  app.post('/api/invite/parse', async (c) => {
    const { text, today } = (await c.req.json()) as { text: string; today: string };
    const ics = parseIcsEvent(text, d.world.tz);
    if (ics) return c.json({ via: 'ics', event: ics });
    if (!d.llm.available) return c.json({ error: 'llm-unavailable' }, 503);
    try {
      const places = [...d.world.places.values()].map((p) => ({ id: p.id, name: p.name }));
      const draft = await d.llm.parseInvite(text, places, today);
      return c.json({
        via: 'llm',
        event: {
          title: draft.title,
          start: zonedToEpoch(draft.date, draft.start, d.world.tz),
          end: zonedToEpoch(draft.date, draft.end, d.world.tz),
          location: draft.locationText,
          placeId: draft.placeId,
          kind: draft.kind,
        },
      });
    } catch (err) {
      return c.json({ error: 'llm-failed', reason: (err as Error).message }, 502);
    }
  });

  // ------------------------------------------------------------------ concierge agent & memory
  app.post('/api/agent', async (c) => {
    if (!d.concierge.available) return c.json({ error: 'llm-unavailable', reason: d.llm.reason }, 503);
    const { message, now, here, day } = (await c.req.json()) as { message: string; now?: number; here?: string; day?: string };
    try {
      return c.json(await d.concierge.ask(message.slice(0, 2000), { now: now ?? Date.now(), ...(here ? { here } : {}), ...(day ? { day } : {}) }));
    } catch (err) {
      return c.json({ error: 'agent-failed', reason: (err as Error).message }, 502);
    }
  });

  /** The attendee's answers to the agent's pending schedule changes (Strands interrupts). */
  app.post('/api/agent/approve', async (c) => {
    if (!d.concierge.available) return c.json({ error: 'llm-unavailable', reason: d.llm.reason }, 503);
    const { decisions } = (await c.req.json()) as { decisions: Record<string, boolean> };
    try {
      return c.json(await d.concierge.answer(decisions ?? {}));
    } catch (err) {
      return c.json({ error: 'agent-failed', reason: (err as Error).message }, 502);
    }
  });

  /** Clears the conversation: the concierge starts fresh. What it remembers about the attendee (memory) stays. */
  app.post('/api/agent/reset', async (c) => {
    await d.concierge.reset();
    return c.json({ ok: true });
  });

  app.get('/api/memory', async (c) => c.json({ items: await d.memory.list(), dir: d.memory.baseDir }));
  app.post('/api/memory', async (c) => {
    const { topic, fact } = (await c.req.json()) as { topic: string; fact: string };
    if (!topic || !fact) return c.json({ error: 'topic and fact are required' }, 400);
    await d.memory.remember(topic.slice(0, 80), fact);
    return c.json({ ok: true });
  });
  app.delete('/api/memory/:key', async (c) => {
    try {
      await d.memory.forget(c.req.param('key'));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });
  app.delete('/api/memory', async (c) => {
    await d.memory.forgetAll();
    await d.concierge.reset();
    return c.json({ ok: true });
  });

  app.post('/api/footprint', async (c) => {
    try {
      return c.json({ services: await awsFootprint() });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  // ------------------------------------------------------------------ write-back
  app.post('/api/sync', async (c) => {
    const { week, options } = (await c.req.json()) as { week: WeekPlan; options: Omit<SyncOptions, 'managedFavorites'> };
    const st = await state();
    const managed = st.managedFavorites ?? [];
    if (d.mode === 'demo') {
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      const plan = computeSync(week, schedule, d.world, { ...options, managedFavorites: managed });
      const favorites = [...new Set([...schedule.favorites, ...plan.favoritesToAdd])];
      const personalTime = [
        ...schedule.personalTime.filter((p) => !plan.personalTimeToDelete.includes(p.personalTimeId)),
        ...plan.personalTimeToCreate.map((p, i) => ({ ...p, personalTimeId: `demo-pt-${Date.now()}-${i}` })),
      ];
      await patchState({ demoSchedule: { ...schedule, favorites, personalTime }, managedFavorites: [...new Set([...managed, ...plan.favoritesToAdd])] });
      return c.json({ simulated: true, plan, failures: [], unconfirmed: [] });
    }
    try {
      const schedule = (await d.gateway.getSchedule()).value;
      const plan = computeSync(week, schedule, d.world, { ...options, managedFavorites: managed });
      const failures: Array<{ op: string; id: string; code: string; message?: string }> = [];
      const failed = (op: string, id: string) => (e: unknown) => void failures.push({ op, id, code: codeOf(e), message: (e as Error).message });
      const total = plan.favoritesToAdd.length + plan.personalTimeToCreate.length + plan.personalTimeToDelete.length;
      let done = 0;
      const tick = (stage: string) => d.hub.emit({ type: 'sync', stage, done: ++done, total });

      const added: string[] = [];
      for (let i = 0; i < plan.favoritesToAdd.length; i += 10) {
        const batch = plan.favoritesToAdd.slice(i, i + 10);
        const r = (await d.gateway.associateFavorites(batch)).value;
        added.push(...r.successful);
        for (const f of r.failed) if (f.code !== 'alreadyFavorited') failures.push({ op: 'favorite', id: f.sessionId, code: f.code });
        for (const _ of batch) tick('favorites');
      }
      // Favorites are only ever added here. Ones that have left the plan (plan.staleFavorites) go back
      // to the attendee, who removes them one by one or not at all (/api/favorites/remove).
      for (const id of plan.personalTimeToDelete) {
        await d.gateway.deletePersonalTime(id).catch(failed('delete-personal-time', id));
        tick('personal time');
      }
      const written: PersonalTimeInput[] = [];
      for (const p of plan.personalTimeToCreate) {
        await d.gateway.createPersonalTime(p).then(() => written.push(p), failed('create-personal-time', p.title));
        tick('personal time');
      }
      await patchState({ managedFavorites: [...new Set([...managed, ...added])] });
      // A create answers with nothing, so read the schedule back: what was sent is either there or named.
      const unconfirmed = written.length ? (await d.gateway.missingPersonalTime(written).catch(() => [])).map((p) => p.title) : [];
      return c.json({ simulated: false, plan, failures, unconfirmed, surfaces: d.gateway.status().counts });
    } catch (err) {
      return apiError(c, err);
    }
  });

  /**
   * Takes sessions off the attendee's favorites. Writing a plan never does this: it only adds.
   * Every session here was chosen by the attendee, one by one, in the review dialog; the request
   * must say so (`confirmed: true`), and only a favorite auto:Invent added itself can be removed.
   */
  app.post('/api/favorites/remove', async (c) => {
    const { sessionIds, confirmed } = (await c.req.json()) as { sessionIds?: unknown; confirmed?: unknown };
    if (confirmed !== true || !Array.isArray(sessionIds) || !sessionIds.length || sessionIds.some((id) => typeof id !== 'string' || !id)) {
      return c.json({ error: 'confirmationRequired', message: 'Removing a favorite needs your confirmation for that session in auto:Invent.' }, 400);
    }
    const ids = [...new Set(sessionIds as string[])];
    const st = await state();
    const managed = st.managedFavorites ?? [];
    const ours = ids.filter((id) => managed.includes(id));
    const failures: Array<{ id: string; code: string; message?: string }> = ids
      .filter((id) => !managed.includes(id))
      .map((id) => ({ id, code: 'notOurs', message: 'auto:Invent didn’t add this favorite, so it won’t remove it.' }));
    const removed: string[] = [];
    if (d.mode === 'demo') {
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      removed.push(...ours);
      await patchState({ demoSchedule: { ...schedule, favorites: schedule.favorites.filter((f) => !ours.includes(f)) }, managedFavorites: managed.filter((id) => !ours.includes(id)) });
      return c.json({ simulated: true, removed, failures });
    }
    for (const id of ours) {
      await d.gateway.disassociateFavorite(id).then(
        () => removed.push(id),
        (e) => failures.push({ id, code: codeOf(e), message: (e as Error).message }),
      );
    }
    await patchState({ managedFavorites: managed.filter((id) => !removed.includes(id)) });
    return c.json({ simulated: false, removed, failures });
  });

  /** One-tap reserve. Never called automatically; the attendee taps it for one session. */
  // Reservation changes need the attendee's explicit confirmation from the app's dialog: a
  // request without `confirmed: true` is refused, so nothing can reserve or cancel a seat by accident.
  const unconfirmed = (c: Context) =>
    c.json({ error: 'confirmationRequired', message: 'Reservation changes need your confirmation in auto:Invent.' }, 400);

  app.post('/api/reserve', async (c) => {
    const { sessionId, confirmed } = (await c.req.json()) as { sessionId: string; confirmed?: unknown };
    if (confirmed !== true || typeof sessionId !== 'string' || !sessionId) return unconfirmed(c);
    if (d.mode === 'demo') {
      const st = await state();
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      const result: BulkResult = { successful: [sessionId], failed: [] };
      await patchState({ demoSchedule: { ...schedule, reserved: [...new Set([...schedule.reserved, sessionId])] } });
      return c.json({ simulated: true, result });
    }
    try {
      return c.json({ simulated: false, result: await d.client.reserveSessions(EVENT_ID, [sessionId]) });
    } catch (err) {
      return apiError(c, err);
    }
  });

  app.post('/api/cancel', async (c) => {
    const { sessionId, confirmed } = (await c.req.json()) as { sessionId: string; confirmed?: unknown };
    if (confirmed !== true || typeof sessionId !== 'string' || !sessionId) return unconfirmed(c);
    if (d.mode === 'demo') {
      const st = await state();
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      await patchState({ demoSchedule: { ...schedule, reserved: schedule.reserved.filter((x) => x !== sessionId) } });
      return c.json({ simulated: true });
    }
    try {
      await d.client.cancelReservation(EVENT_ID, sessionId);
      return c.json({ simulated: false });
    } catch (err) {
      return apiError(c, err);
    }
  });

  app.post('/api/watch', async (c) => {
    const { sessionIds } = (await c.req.json()) as { sessionIds: string[] };
    d.watcher.setWatched(sessionIds);
    await patchState({ watched: sessionIds });
    return c.json({ watching: d.watcher.list().length });
  });

  /**
   * A commitment the attendee just applied: written to their official schedule as personal time, via MCP.
   * `option` is one they hold beside their pick for that time; it is written marked as an option.
   */
  app.post('/api/schedule/commitment', async (c) => {
    const { title, start, end, placeId, room, option } = (await c.req.json()) as { title: string; start: number; end: number; placeId: string; room?: string; option?: boolean };
    const entries = commitmentEntries(title, start, end, whereOf(withRoom({}, room), d.world.places.get(placeId)?.name ?? placeId), d.world.tz, option === true);
    if (d.mode === 'demo') {
      const st = await state();
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      const added = entries.map((e, n) => ({ ...e, personalTimeId: `demo-pt-${Date.now()}-${n}` }));
      await patchState({ demoSchedule: { ...schedule, personalTime: [...schedule.personalTime, ...added] } });
      return c.json({ simulated: true, via: 'demo', confirmed: true });
    }
    try {
      let via = 'mcp';
      // A commitment past midnight is written as two blocks, since one can't cross it.
      for (const e of entries) via = (await d.gateway.createPersonalTime(e)).via;
      // A create answers with nothing, so say whether the entry can be seen on the schedule.
      const confirmed = (await d.gateway.missingPersonalTime(entries).catch(() => entries)).length === 0;
      return c.json({ simulated: false, via, confirmed });
    } catch (err) {
      return apiError(c, err);
    }
  });

  /** Takes a commitment back off the official schedule (one auto:Invent wrote), e.g. after switching to another option. */
  app.post('/api/schedule/commitment/remove', async (c) => {
    const { title, start, end, placeId, option } = (await c.req.json()) as { title: string; start: number; end: number; placeId: string; option?: boolean };
    const wanted = commitmentEntries(title, start, end, d.world.places.get(placeId)?.name ?? placeId, d.world.tz, option === true);
    const matches = (p: PersonalTime) =>
      isSyncEntry(p) &&
      wanted.some((w) => w.title === p.title && w.startDateTime.slice(0, 16) === p.startDateTime.slice(0, 16) && w.endDateTime.slice(0, 16) === p.endDateTime.slice(0, 16));
    if (d.mode === 'demo') {
      const st = await state();
      const schedule = st.demoSchedule ?? { reserved: [], favorites: [], personalTime: [] };
      const keep = schedule.personalTime.filter((p) => !matches(p));
      await patchState({ demoSchedule: { ...schedule, personalTime: keep } });
      return c.json({ simulated: true, via: 'demo', removed: schedule.personalTime.length - keep.length });
    }
    try {
      const schedule = (await d.gateway.getSchedule()).value;
      let via = 'mcp';
      let removed = 0;
      for (const p of schedule.personalTime.filter(matches)) {
        via = (await d.gateway.deletePersonalTime(p.personalTimeId)).via;
        removed++;
      }
      return c.json({ simulated: false, via, removed });
    } catch (err) {
      return apiError(c, err);
    }
  });

  app.get('/api/mcp/status', async (c) => {
    if (d.mode === 'demo') return c.json({ demo: true, connected: false, tools: [], counts: { mcp: 0, rest: 0 }, recent: [], lastError: null });
    if (d.auth.status().signedIn) await d.mcp.listTools().catch(() => undefined);
    return c.json({ demo: false, ...d.gateway.status() });
  });

  // ------------------------------------------------------------------ live events
  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      const off = d.hub.on((e) => void stream.writeSSE({ data: JSON.stringify(e) }));
      stream.onAbort(off);
      while (!stream.aborted) {
        await stream.writeSSE({ event: 'ping', data: String(Date.now()) });
        await stream.sleep(25_000);
      }
    }),
  );

  // ------------------------------------------------------------------ static UI
  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (rel.includes('..')) return c.text('Not found', 404);
    const file = join(WEB_DIST, rel || 'index.html');
    try {
      const body = await readFile(file);
      return c.body(body, 200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    } catch {
      try {
        const html = await readFile(join(WEB_DIST, 'index.html'));
        return c.body(html, 200, { 'content-type': MIME['.html']! });
      } catch {
        return c.html(page('Web app not built', 'Run <code>npm run build:web</code>, or start with <code>npm start</code>, which builds it for you.'), 503);
      }
    }
  });

  return app;
}

function codeOf(e: unknown): string {
  return e instanceof EventsApiError ? e.kind : 'error';
}

function apiError(c: Context, err: unknown) {
  if (err instanceof EventsApiError) {
    const messages: Record<string, string> = {
      authentication: 'Please sign in with your AWS Builder ID.',
      notRegistered: 'This Builder ID isn’t registered for re:Invent 2026. Register on the re:Invent site first.',
      operationClosed: 'This operation is closed right now (reservations open through the API on October 8, 2026).',
      throttled: 'The Events API asked us to slow down. Try again in a minute.',
    };
    return c.json({ error: err.kind, message: messages[err.kind] ?? err.message }, (err.status || 502) as 400);
  }
  return c.json({ error: 'internal', message: (err as Error).message }, 500);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

function page(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:3rem;max-width:40rem"><h1>${title}</h1><p>${body}</p></body>`;
}

/** A commitment as personal time: the pick under its own name, an option the attendee holds beside it marked as one. */
function commitmentEntries(title: string, start: number, end: number, location: string, tz: string, option = false): PersonalTimeInput[] {
  const f = option ? { title: optionTitle(title), lines: ['One of your options for this time. Switch in auto:Invent.'] } : { title, lines: ['Added from auto:Invent.'] };
  return personalTimeEntries(start, end, { ...f, location }, tz);
}
