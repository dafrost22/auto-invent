import { create } from 'zustand';
import {
  PlanContext,
  addOption,
  commitmentRef,
  dedupeCommitments,
  defaultPlanRequest,
  fixedChangeDays,
  pickFixed,
  replanFrom,
  restoreOrphans,
  sameFixedItems,
  whereOf,
  withRoom,
  insertCommitment,
  otherOptions,
  sameCommitment,
  removeCommitment,
  emptyProfile,
  extractProfileKeywords,
  findMeetingSlot,
  formatTime,
  localDate,
  normalizeCatalog,
  planWeek,
  replanDay,
  scoreCatalog,
  whatNow,
  replayCommitment,
  zonedToEpoch,
  type Catalog,
  type Commitment,
  type Event,
  type LlmHints,
  type NowOption,
  type PlanDiff,
  type PlanRequest,
  type Profile,
  type Proposal,
  type Schedule,
  type Scored,
  type SessionItem,
  type SlotOption,
  type TravelItem,
  type WeekPlan,
  type World,
} from '@auto-invent/core';
import { ApiError, detectBackend, type Backend, type Persona, type Status, type SyncChoice } from './backend';
import { previewExpired } from './preview';
import { liveReserved } from './reserved';
import { officialChanges } from './official';
import { addedReport, removedReport, syncReport } from './sync-report';
import { DATA_VERSION, makeWorld, type LogisticsOverrides } from './world';

export type View = 'setup' | 'now' | 'day' | 'week' | 'map' | 'settings';

export type Pending = {
  title: string;
  detail?: string;
  week: WeekPlan;
  diff: PlanDiff;
  request?: PlanRequest;
  profile?: Profile;
};

export type ChatMessage = {
  role: 'you' | 'agent';
  text: string;
  proposals?: Proposal[];
  tools?: string[];
  approvals?: Array<{ id: string; tool: string; summary: string; decided?: boolean }>;
  reservations?: string[];
  at: number;
};

/** The action on the toast that offers the favorites review. */
const REVIEW_FAVORITES = 'Review';

export type Toast = { id: number; text: string; tone: 'info' | 'ok' | 'warn' | 'error'; action?: { label: string; run: () => void } };

export const EVENT_DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
/** Sunday has no sessions, but badge pickup and kickoff activities: plan it if you arrive early. */
export const ARRIVAL_DAY = '2026-11-29';
export const PLAN_DAYS = [ARRIVAL_DAY, ...EVENT_DAYS];

type Persisted = {
  profile: Profile | null;
  request: PlanRequest | null;
  week: WeekPlan | null;
  hints: LlmHints | null;
  notes: Record<string, string>;
  checks: Record<string, 'attended' | 'skipped'>;
  watched: string[];
  overrides: LogisticsOverrides;
  onboarded: boolean;
  personaId: string | null;
  resumeText: string;
  chat: ChatMessage[];
  /** {@link DATA_VERSION} the saved week was planned with. */
  planData?: string;
};

type State = Persisted & {
  chatOpen: boolean;
  ready: boolean;
  error: string | null;
  backend: Backend | null;
  status: Status | null;
  world: World;
  catalog: Catalog | null;
  event: Event | null;
  newSessionIds: string[];
  scores: Map<string, Scored>;
  schedule: Schedule | null;
  personas: Persona[];
  view: View;
  day: string;
  selected: string | null;
  pending: Pending | null;
  toasts: Toast[];
  simNow: number | null;
  /** When the preview time was chosen (real time), so a pre-event preview can end when the event starts. */
  simSetAt: number | null;
  here: string | null;
  busy: string | null;
  nowOptions: NowOption[];
  slots: SlotOption[] | null;
  noticeCollapsed: boolean;
  /** A session waiting for the attendee to confirm a reservation in the dialog. */
  confirmReserve: string | null;
  /** The confirmed reservation request is in flight. */
  reserving: boolean;
  /** Favorites auto:Invent added whose sessions have left the plan, as of the last write. Never removed without the attendee choosing each one. */
  staleFavorites: string[];
  /** The review dialog for them is open. */
  reviewingFavorites: boolean;
  removingFavorites: boolean;
};

type Actions = {
  init(): Promise<void>;
  setView(v: View): void;
  setDay(d: string): void;
  select(id: string | null): void;
  toast(text: string, tone?: Toast['tone'], action?: Toast['action']): void;
  /** Opens or closes the review of favorites that have left the plan. */
  reviewFavorites(open: boolean): void;
  /** Removes the favorites the attendee chose in that review. */
  removeFavorites(ids: string[]): Promise<void>;
  dismissToast(id: number): void;
  setProfile(p: Profile): void;
  profileFromText(text: string): Promise<void>;
  usePersona(p: Persona): void;
  patchRequest(p: Partial<PlanRequest>): void;
  toggleAnchor(id: string): void;
  build(opts?: { quiet?: boolean }): Promise<void>;
  rerank(): Promise<void>;
  now(): number;
  setSimNow(t: number | null): void;
  /** Drops a preview chosen before the event once the event has started. */
  expirePreview(): void;
  setHere(id: string | null): void;
  currentPlace(): string;
  refreshNow(): void;
  proposeRequest(title: string, patch: Partial<PlanRequest>, detail?: string): void;
  proposeProfile(title: string, patch: Partial<Profile>): void;
  addCommitment(c: Omit<Commitment, 'id'>): void;
  /** Adds another option for the same slot as `toId` (e.g. a second party that evening); `toId` stays the pick. */
  addOptionTo(toId: string, c: Omit<Commitment, 'id' | 'group' | 'standby'>): void;
  /**
   * Makes a fixed item (a session id, or `cm:<commitment id>`) the pick for its slot. The plan
   * and its travel re-route to it; what it clashes with is set aside, never cancelled.
   */
  pickInstead(ref: string): void;
  /** Removes a commitment or option; a removed main pick hands the slot to the next option. */
  dropCommitment(id: string): void;
  /**
   * Sets where inside its property an event is (a venue, restaurant or room). It's a label, not
   * a plan change, so it's saved at once; the entry on the official schedule is updated to match.
   */
  setCommitmentRoom(id: string, room: string): void;
  runningLate(minutes: number): void;
  sessionFull(sessionId?: string): void;
  findSlot(q: { date: string; durationMin: number; from: number; to: number; placeId?: string }): void;
  applyPending(): void;
  discardPending(): void;
  setNote(id: string, text: string): void;
  setCheck(id: string, v: 'attended' | 'skipped' | null): void;
  /** Asks to reserve a seat: opens the confirmation dialog. Never reserves on its own. */
  reserve(id: string): void;
  /** Reserves the session waiting in the dialog. Only the dialog's confirm button calls this. */
  confirmReservation(): Promise<void>;
  dismissReserve(): void;
  sync(options: SyncChoice): Promise<void>;
  setOverrides(o: LogisticsOverrides): void;
  collapseNotice(v: boolean): void;
  reset(): Promise<void>;
  askAgent(text: string): Promise<void>;
  decide(id: string, approved: boolean): Promise<void>;
  openChat(v: boolean): void;
  /** Clears the conversation here and in the concierge. Saved preferences (memory) stay. */
  clearChat(): Promise<void>;
  review(p: Proposal): void;
  memoryEvent(topic: string, fact: string): void;
};

export type Store = State & Actions;

// resumeText is deliberately not persisted: only the derived profile is kept.
const persistKeys: Array<keyof Persisted> = ['profile', 'request', 'week', 'hints', 'notes', 'checks', 'watched', 'overrides', 'onboarded', 'personaId', 'chat', 'planData'];

function sessionsIn(week: WeekPlan | null): string[] {
  return week ? week.days.flatMap((d) => d.items.filter((i): i is SessionItem => i.kind === 'session').map((i) => i.sessionId)) : [];
}

export function diffWeeks(a: WeekPlan | null, b: WeekPlan): PlanDiff {
  const before = new Set(sessionsIn(a));
  const after = new Set(sessionsIn(b));
  return {
    kept: [...after].filter((x) => before.has(x)),
    dropped: [...before].filter((x) => !after.has(x)),
    added: [...after].filter((x) => !before.has(x)),
  };
}

export const useStore = create<Store>((set, get) => {
  const commitmentId = () => `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  /** Adds "how you get there and back" to the pending change for a commitment it now routes to. */
  const describeTrip = (c: Commitment) => {
    const { world } = get();
    const p = get().pending;
    const day = p?.week.days.find((d) => d.items.some((i) => i.kind === 'commitment' && i.commitmentId === c.id));
    if (!p || !day) return;
    // A party's trip there can leave after it starts (arriving a little late is fine), so match
    // legs by where they go rather than by their order in the day.
    const legs = day.items.filter((i): i is TravelItem => i.kind === 'travel');
    const before = legs.filter((l) => l.leg.to === c.placeId && l.end <= c.end).at(-1);
    const after = legs.find((l) => l.leg.from === c.placeId && l.start >= c.end - 60_000);
    const f = (ms: number) => formatTime(ms, world.tz);
    const name = (id: string) => world.places.get(id)?.name ?? id;
    const parts = [
      before && before.leg.to === c.placeId
        ? `Leave ${name(before.leg.from)} by ${f(before.leaveBy)} (${before.leg.mode}, about ${Math.round(before.leg.minutes)} min).`
        : null,
      after
        ? `Afterwards, ${after.leg.mode} to ${name(after.leg.to)}, about ${Math.round(after.leg.minutes)} min${after.leg.mode === 'cab' ? `: ${after.leg.reason.toLowerCase()}` : ''}.`
        : null,
    ].filter(Boolean);
    if (parts.length) set({ pending: { ...p, detail: [p.detail, ...parts].filter(Boolean).join(' ') } });
  };
  /** A commitment as the official schedule should show it: the pick as itself, one held beside it as an option. */
  const official = (c: Commitment) => ({ title: c.title, start: c.start, end: c.end, placeId: c.placeId, ...(c.room ? { room: c.room } : {}), ...(c.standby ? { option: true } : {}) });
  // One write to the official schedule at a time, in the order they were asked for: two at once
  // can each read the schedule before the other has changed it.
  let officialTurn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = officialTurn.then(run, run);
    officialTurn = next.catch(() => undefined);
    return next;
  };
  /** `quiet`: say nothing when it simply worked (an option written beside the pick); a problem is always said. */
  const putOnOfficial = (c: Commitment, quiet = false) =>
    inTurn(async () => {
      const backend = get().backend;
      if (!backend) return;
      try {
        const said = addedReport(c.title, await backend.addCommitment(official(c)));
        if (!quiet || said.tone !== 'ok') get().toast(said.text, said.tone);
      } catch (err) {
        get().toast(`Couldn’t add “${c.title}” to your re:Invent schedule: ${(err as Error).message}`, 'warn');
      }
    });
  /** How many entries came off. */
  const takeOffOfficial = (c: Commitment, quiet = false) =>
    inTurn(async () => {
      const backend = get().backend;
      if (!backend) return 0;
      try {
        const r = await backend.removeCommitment(official(c));
        if (r.removed && !quiet) get().toast(r.simulated ? `Demo: took “${c.title}” off your practice re:Invent schedule` : `Took “${c.title}” off your re:Invent schedule`, 'ok');
        return r.removed;
      } catch (err) {
        get().toast(`Couldn’t take “${c.title}” off your re:Invent schedule: ${(err as Error).message}`, 'warn');
        return 0;
      }
    });
  /** An entry that says something out of date (a venue filled in, a time moved) is replaced, if it was there at all. */
  const refreshOfficial = async (old: Commitment, next: Commitment) => {
    if (await takeOffOfficial(old, true)) await putOnOfficial(next, !!next.standby);
  };
  /** A pick that became an option, or an option that became the pick: the old entry comes off and the new one goes on. */
  const relabelOfficial = async (was: Commitment, next: Commitment) => {
    await takeOffOfficial(was, true);
    await putOnOfficial(next, !!next.standby);
  };

  const persist = () => {
    const s = get();
    if (!s.backend) return;
    const out: Record<string, unknown> = {};
    for (const k of persistKeys) out[k] = s[k];
    void s.backend.saveState(out).catch(() => undefined);
  };

  const rescore = (profile: Profile | null, request: PlanRequest | null, hints: LlmHints | null) => {
    const { catalog } = get();
    if (!catalog || !profile) return new Map<string, Scored>();
    return scoreCatalog(catalog.sessions, profile, {
      pinned: new Set(request?.anchors ?? []),
      banned: new Set(request?.banned ?? []),
      ...(hints ? { llm: hints } : {}),
    });
  };

  const ctxFor = (request: PlanRequest, scores = get().scores) => new PlanContext(get().world, get().catalog!, scores, request);

  const watchPlanB = (week: WeekPlan) => {
    const ids = [
      ...new Set(
        week.days.flatMap((d) =>
          d.items.filter((i): i is SessionItem => i.kind === 'session').flatMap((i) => [...(i.reserved ? [] : [i.sessionId]), ...i.planB.map((b) => b.sessionId)]),
        ),
      ),
    ].slice(0, 120);
    set({ watched: ids });
    void get().backend?.watch(ids).catch(() => undefined);
  };

  return {
    ready: false,
    error: null,
    backend: null,
    status: null,
    world: makeWorld(),
    catalog: null,
    event: null,
    newSessionIds: [],
    scores: new Map(),
    schedule: null,
    personas: [],
    view: 'setup',
    day: EVENT_DAYS[0]!,
    selected: null,
    pending: null,
    toasts: [],
    simNow: null,
    simSetAt: null,
    here: null,
    busy: null,
    nowOptions: [],
    slots: null,
    noticeCollapsed: false,
    confirmReserve: null,
    staleFavorites: [],
    reviewingFavorites: false,
    removingFavorites: false,
    reserving: false,
    profile: null,
    request: null,
    week: null,
    hints: null,
    notes: {},
    checks: {},
    watched: [],
    overrides: {},
    onboarded: false,
    personaId: null,
    resumeText: '',
    chat: [],
    chatOpen: false,

    async init() {
      try {
        const backend = await detectBackend();
        const [status, saved] = await Promise.all([backend.status(), backend.loadState()]);
        set({ backend, status });
        const overrides = (saved.overrides as LogisticsOverrides | undefined) ?? {};
        const world = makeWorld(overrides);
        set({ world, overrides });

        const needsSignIn = status.mode === 'real' && !status.auth.signedIn;
        if (needsSignIn) {
          set({ ready: true, view: 'setup' });
          return;
        }
        set({ busy: 'Loading the session catalog…' });
        const cat = await backend.catalog();
        const catalog = normalizeCatalog(cat.sessions, world);
        const personas = status.mode === 'real' ? [] : await backend.personas().catch(() => []);
        const restored: Partial<Persisted> = {};
        for (const k of persistKeys) if (saved[k] !== undefined) (restored as Record<string, unknown>)[k] = saved[k];
        set({ catalog, event: cat.event, newSessionIds: cat.newSessionIds, personas, ...restored });
        const s = get();
        set({ scores: rescore(s.profile, s.request, s.hints) });
        const schedule = await backend.schedule().catch(() => null);
        set({ schedule, ready: true, busy: null, view: s.onboarded && s.week ? 'day' : 'setup' });
        // The official schedule is the truth for reservations: a seat released or taken in the
        // official app changes what the plan must keep locked.
        const reservedNow = status.mode === 'real' ? liveReserved(s.request, schedule) : null;
        if (reservedNow) set({ request: { ...s.request!, reserved: reservedNow } });
        const request = get().request;
        if (s.onboarded && request && !s.week) await get().build({ quiet: true });
        else if (s.onboarded && request && s.week && s.planData !== DATA_VERSION) {
          // The logistics data changed since this week was planned: move re:Play to its
          // official time and place, and replan, rather than show routes to old places.
          const replay = replayCommitment(world);
          const commitments = request.commitments.map((c) =>
            replay && c.placeId === replay.placeId && c.kind === 'party' ? { ...c, start: replay.start, end: replay.end, title: replay.title } : c,
          );
          set({ request: { ...request, commitments } });
          await get().build({ quiet: true });
          get().toast('re:Invent logistics were updated since your plan was built, so your week was replanned.', 'info');
        } else if (s.onboarded && request && s.week && reservedNow) {
          await get().build({ quiet: true });
          get().toast('Your reservations changed on your official schedule, so your week was replanned.', 'info');
        }

        backend.subscribe((e) => {
          if (e.type === 'seat-open') {
            const title = get().catalog?.byId.get(e.sessionId)?.title ?? e.sessionId;
            get().toast(`A seat opened: ${title}`, 'info', { label: 'Reserve', run: () => void get().reserve(e.sessionId) });
          } else if (e.type === 'new-sessions') {
            get().toast(`${e.sessionIds.length} new session${e.sessionIds.length === 1 ? '' : 's'} added to the catalog`, 'info', {
              label: 'Refresh plan',
              run: () => void get().build(),
            });
          }
        });
      } catch (err) {
        set({ ready: true, busy: null, error: err instanceof ApiError ? err.message : (err as Error).message });
      }
    },

    setView: (view) => {
      set({ view });
      if (view === 'now') get().refreshNow();
    },
    setDay: (day) => set({ day }),
    select: (selected) => set({ selected }),

    toast(text, tone = 'info', action) {
      const id = Date.now() + Math.random();
      set({ toasts: [...get().toasts.slice(-3), { id, text, tone, ...(action ? { action } : {}) }] });
      if (!action) setTimeout(() => get().dismissToast(id), 6000);
    },
    dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

    setProfile(profile) {
      set({ profile, scores: rescore(profile, get().request, get().hints) });
      persist();
    },

    async profileFromText(text) {
      const { backend, catalog } = get();
      if (!catalog) return;
      set({ busy: 'Reading your background…', resumeText: text });
      const viaLlm = get().status?.llm.available ? await backend?.extractProfile(text) : null;
      const profile = viaLlm ?? extractProfileKeywords(text, catalog);
      set({ busy: null });
      get().setProfile(profile);
      get().toast(viaLlm ? 'Profile built with Claude on Bedrock' : 'Profile built from keywords. Adjust the tags if anything is off.', 'ok');
    },

    usePersona(p) {
      const request = defaultPlanRequest({ days: p.days.filter((d) => PLAN_DAYS.includes(d)), hotelId: p.hotelId, anchors: p.anchors });
      set({ personaId: p.id, resumeText: p.resumeText, request });
      get().setProfile(p.profile);
    },

    patchRequest(patch) {
      const base = get().request ?? defaultPlanRequest({ days: EVENT_DAYS.slice(0, 4), hotelId: 'venetian' });
      const request = { ...base, ...patch };
      set({ request, scores: rescore(get().profile, request, get().hints) });
      persist();
    },

    toggleAnchor(id) {
      const r = get().request ?? defaultPlanRequest({ days: EVENT_DAYS.slice(0, 4), hotelId: 'venetian' });
      const anchors = r.anchors.includes(id) ? r.anchors.filter((a) => a !== id) : [...r.anchors, id];
      get().patchRequest({ anchors });
    },

    async build(opts = {}) {
      const { catalog, request, profile } = get();
      if (!catalog || !request || !profile) return;
      if (!hasInterests(profile) && !(request.anchors.length > 0)) {
        get().toast('Add a few interests first (services, topics or areas), or pick some must-see sessions. With none, every session scores zero.', 'warn');
        return;
      }
      set({ busy: 'Building your week…' });
      await new Promise((r) => setTimeout(r, 20));
      const scores = rescore(profile, request, get().hints);
      const week = planWeek(ctxFor(request, scores));
      set({ week, scores, busy: null, onboarded: true, day: request.days[0] ?? get().day, planData: DATA_VERSION });
      persist();
      watchPlanB(week);
      if (!opts.quiet) {
        const moved = Object.keys(week.anchorMoves).length;
        get().toast(
          `${week.totals.sessions} sessions over ${week.days.length} days, about ${(week.totals.walkKm * 0.621).toFixed(1)} miles on foot${moved ? `. Moved ${moved} must-see${moved > 1 ? 's' : ''} to a repeat that fits.` : '.'}`,
          'ok',
        );
      }
      if (!get().hints && get().status?.llm.available) void get().rerank();
    },

    async rerank() {
      const { backend, catalog, profile, scores } = get();
      if (!backend || !catalog || !profile) return;
      const top = [...scores.values()]
        .filter((s) => s.tier !== 'skip')
        .sort((a, b) => b.score - a.score)
        .slice(0, 160)
        .map((s) => catalog.byId.get(s.id)!)
        .map((s) => ({ id: s.id, title: s.title, abstract: s.abstract, type: s.type, level: s.levelLabel }));
      set({ busy: 'Claude is reranking your top sessions…' });
      const hints = await backend.rerank(profile, top);
      set({ busy: null });
      if (hints) {
        set({ hints });
        await get().build({ quiet: true });
        get().toast('Reranked with Claude on Bedrock', 'ok');
      }
    },

    now() {
      return get().simNow ?? Date.now();
    },
    setSimNow(t) {
      set({ simNow: t, simSetAt: t === null ? null : Date.now() });
      get().refreshNow();
    },
    expirePreview() {
      const { simSetAt, week, world } = get();
      if (previewExpired(simSetAt, Date.now(), week?.days[0]?.date ?? EVENT_DAYS[0]!, world.tz)) get().setSimNow(null);
    },
    setHere(here) {
      set({ here });
      get().refreshNow();
    },

    currentPlace() {
      const { here, week, request, world } = get();
      if (here) return here;
      const t = get().now();
      const date = localDate(t, world.tz);
      const items = week?.days.find((d) => d.date === date)?.items ?? [];
      const last = [...items].reverse().find((i) => i.start <= t && 'placeId' in i && i.placeId) as { placeId: string } | undefined;
      return last?.placeId ?? request?.hotelId ?? 'venetian';
    },

    refreshNow() {
      const { week, request, catalog } = get();
      if (!week || !request || !catalog) return;
      set({ nowOptions: whatNow(ctxFor(request), week, get().now(), get().currentPlace()) });
    },

    proposeRequest(title, patch, detail) {
      const { request, week, profile } = get();
      if (!request || !profile) return;
      const next = { ...request, ...patch };
      const scores = rescore(profile, next, get().hints);
      // A change to the fixed items (an event added, a pick switched) re-plans only its own day.
      const w = replanFrom(ctxFor(next, scores), week, request);
      set({ pending: { title, ...(detail ? { detail } : {}), week: w, diff: diffWeeks(week, w), request: next } });
    },

    proposeProfile(title, patch) {
      const { request, week, profile } = get();
      if (!request || !profile) return;
      const nextProfile = { ...profile, ...patch };
      const scores = rescore(nextProfile, request, get().hints);
      const w = planWeek(ctxFor(request, scores));
      set({ pending: { title, week: w, diff: diffWeeks(week, w), profile: nextProfile } });
    },

    addCommitment(c) {
      const r = get().request;
      if (!r) return;
      const already = sameCommitment(r.commitments, c);
      if (already) {
        get().toast(`“${already.title}” is already on your plan.`, 'info');
        return;
      }
      const commitment: Commitment = { ...c, id: commitmentId() };
      const { commitments, optionOf } = insertCommitment(r.commitments, commitment);
      if (optionOf) {
        get().proposeRequest(
          `Add “${c.title}” as another option to “${optionOf.title}”`,
          { commitments },
          `It overlaps “${optionOf.title}”, which stays your pick. Switch between them any time from the Day view.`,
        );
        return;
      }
      get().proposeRequest(`Add “${c.title}” at ${whereOf(c, get().world.places.get(c.placeId)?.name ?? c.placeId)}`, { commitments });
      describeTrip(commitment);
    },

    addOptionTo(toId, c) {
      const r = get().request;
      const target = r?.commitments.find((x) => x.id === toId);
      if (!r || !target) return;
      get().proposeRequest(
        `Add “${c.title}” as another option to “${target.title}”`,
        { commitments: addOption(r.commitments, { ...c, id: commitmentId() }, toId) },
        `“${target.title}” stays your pick until you switch.`,
      );
    },

    pickInstead(ref) {
      const { request: r, week, catalog } = get();
      if (!r || !catalog) return;
      const next = pickFixed(r, week, catalog, ref);
      const c = ref.startsWith('cm:') ? next.commitments.find((x) => commitmentRef(x.id) === ref) : undefined;
      const name = c?.title ?? catalog.byId.get(ref)?.title ?? ref;
      // Say what gives way, and that nothing is lost by it.
      const aside = [
        ...next.commitments.filter((x) => x.standby && !r.commitments.find((y) => y.id === x.id)?.standby).map((x) => `“${x.title}” stays on your list`),
        ...(next.sidelined ?? [])
          .filter((id) => !(r.sidelined ?? []).includes(id))
          .map((id) => `${r.reserved.includes(id) ? 'your seat in' : 'your must-see'} “${catalog.byId.get(id)?.title ?? id}” ${r.reserved.includes(id) ? 'stays reserved' : 'stays a favorite'}`),
      ];
      get().proposeRequest(
        `Go to “${name}” instead`,
        { commitments: next.commitments, sidelined: next.sidelined ?? [] },
        aside.length ? `${aside.join('; ').replace(/^./, (ch) => ch.toUpperCase())}. Switch back any time from the Day view.` : undefined,
      );
      if (c) describeTrip(c);
    },

    setCommitmentRoom(id, room) {
      const { request: r, week } = get();
      const was = r?.commitments.find((c) => c.id === id);
      if (!r || !was) return;
      const next = withRoom(was, room);
      if ((was.room ?? '') === (next.room ?? '')) return;
      const patch = (list: Commitment[]) => list.map((c) => (c.id === id ? withRoom(c, room) : c));
      // The plan itself doesn't move: the same commitment, at the same place and time.
      set({ request: { ...r, commitments: patch(r.commitments) }, week: week ? { ...week, request: { ...week.request, commitments: patch(week.request.commitments) } } : week });
      persist();
      void refreshOfficial(was, next);
    },

    dropCommitment(id) {
      const { request: r, catalog } = get();
      const c = r?.commitments.find((x) => x.id === id);
      if (!r || !c || !catalog) return;
      const heir = c.standby ? undefined : otherOptions(r.commitments, id)[0];
      // Anything set aside for it (a reserved session, say) comes back.
      const next = restoreOrphans({ ...r, commitments: removeCommitment(r.commitments, id) }, catalog);
      get().proposeRequest(`Remove “${c.title}”`, { commitments: next.commitments, sidelined: next.sidelined ?? [] }, heir ? `“${heir.title}” becomes your pick for that slot.` : undefined);
    },

    runningLate(minutes) {
      const { week, request, world } = get();
      if (!week || !request) return;
      const t = get().now();
      const date = localDate(t, world.tz);
      const r = replanDay(ctxFor(request), week, date, { time: t + minutes * 60_000, place: get().currentPlace() });
      set({ pending: { title: `Running ${minutes} min late`, detail: 'Here’s the rest of today from where you are.', week: r.week, diff: r.diff } });
    },

    sessionFull(sessionId) {
      const { week, request, world } = get();
      if (!week || !request) return;
      const t = get().now();
      const date = localDate(t, world.tz);
      const day = week.days.find((d) => d.date === date);
      const target =
        sessionId ??
        (day?.items.find((i): i is SessionItem => i.kind === 'session' && i.end > t)?.sessionId ?? null);
      if (!target) {
        get().toast('No upcoming session today to replace.', 'warn');
        return;
      }
      const s = get().catalog?.byId.get(target);
      const r = replanDay(ctxFor(request), week, date, { time: t, place: get().currentPlace() }, { ban: [target] });
      set({
        pending: {
          title: `“${s?.title ?? target}” is full`,
          detail: 'Swapped in the best backup and re-solved the rest of today.',
          week: r.week,
          diff: r.diff,
          request: { ...request, banned: [...request.banned, target] },
        },
      });
    },

    findSlot(q) {
      const { week, request } = get();
      if (!week || !request) return;
      set({ slots: findMeetingSlot(ctxFor(request), week, q) });
    },

    applyPending() {
      const p = get().pending;
      if (!p) return;
      const profile = p.profile ?? get().profile;
      const request = p.request ?? get().request;
      // Keep the official schedule in step with what the attendee holds: the pick for a slot goes
      // on as itself and the options beside it as options, a switch re-labels both, and anything
      // removed comes off (only entries auto:Invent wrote).
      const { added, removed, switched, changed } = officialChanges(get().request?.commitments ?? [], request?.commitments ?? []);
      // Stamped when applied: suggestions made against the plan before this are now out of date.
      set({ week: { ...p.week, generatedAt: Date.now() }, pending: null, profile, request, scores: rescore(profile, request, get().hints) });
      for (const c of removed) void takeOffOfficial(c);
      for (const c of added) void putOnOfficial(c, !!c.standby);
      for (const [was, c] of switched) void relabelOfficial(was, c);
      for (const [was, c] of changed) void refreshOfficial(was, c);
      persist();
      watchPlanB(p.week);
      get().refreshNow();
      get().toast('Plan updated', 'ok');
      get().memoryEvent('Plan changes', p.title);
    },
    discardPending: () => set({ pending: null }),

    setNote(id, text) {
      set({ notes: { ...get().notes, [id]: text } });
      persist();
    },
    setCheck(id, v) {
      const checks = { ...get().checks };
      if (v) checks[id] = v;
      else delete checks[id];
      set({ checks });
      persist();
      const x = get().catalog?.byId.get(id);
      if (v && x) get().memoryEvent(v === 'attended' ? 'Sessions attended' : 'Sessions skipped', `${x.title} (${x.type}, ${x.levelLabel})`);
    },

    // Every reservation change goes through a confirmation dialog: a seat is never reserved by
    // one stray click, a toast action or the agent. reserve() only opens it.
    reserve(id) {
      if (!get().reserving) set({ confirmReserve: id });
    },
    dismissReserve() {
      if (!get().reserving) set({ confirmReserve: null });
    },

    async confirmReservation() {
      const { backend, catalog, confirmReserve: id, reserving } = get();
      if (!backend || !id || reserving) return;
      const title = catalog?.byId.get(id)?.title ?? id;
      set({ reserving: true });
      try {
        const r = await backend.reserve(id, { confirmed: true });
        const failed = r.result.failed[0];
        if (failed) {
          const why: Record<string, string> = {
            sessionFull: 'it’s full',
            scheduleConflict: 'it clashes with another reservation',
            alreadyScheduled: 'you already have it',
            sessionNotReservable: 'it doesn’t take reservations (walk up)',
            timePassed: 'it has already started',
            insufficientAccess: 'your pass doesn’t include it',
          };
          get().toast(`Couldn’t reserve “${title}”: ${why[failed.code] ?? 'the API refused it'}.`, 'warn');
        } else {
          get().toast(`Reserved “${title}”${r.simulated ? ' (demo)' : ''}`, 'ok');
          get().memoryEvent('Reservations', title);
          set({ schedule: await backend.schedule().catch(() => get().schedule) });
          const req = get().request;
          if (req && !req.reserved.includes(id)) get().patchRequest({ reserved: [...req.reserved, id] });
        }
      } catch (err) {
        get().toast((err as Error).message, 'error');
      } finally {
        set({ reserving: false, confirmReserve: null });
      }
    },

    reviewFavorites(open) {
      if (get().removingFavorites) return;
      // The toast that offered the review has done its job; left up, it would sit on top of the dialog.
      set({ reviewingFavorites: open, ...(open ? { toasts: get().toasts.filter((t) => t.action?.label !== REVIEW_FAVORITES) } : {}) });
    },

    // Only the review dialog calls this, with the sessions the attendee chose one by one.
    async removeFavorites(ids) {
      const { backend, removingFavorites } = get();
      if (!backend || !ids.length || removingFavorites) return;
      set({ removingFavorites: true });
      try {
        const r = await backend.removeFavorites(ids, { confirmed: true });
        const said = removedReport(r);
        get().toast(said.text, said.tone);
        set({ staleFavorites: get().staleFavorites.filter((id) => !r.removed.includes(id)), schedule: await backend.schedule().catch(() => get().schedule) });
      } catch (err) {
        get().toast((err as Error).message, 'error');
      } finally {
        set({ removingFavorites: false, reviewingFavorites: false });
      }
    },

    async sync(options) {
      const { backend, week } = get();
      if (!backend || !week) return;
      set({ busy: 'Writing your plan to your re:Invent schedule…' });
      try {
        const r = await backend.sync(week, options);
        const said = syncReport(r);
        const stale = r.plan.staleFavorites;
        set({ staleFavorites: stale });
        // Writing only adds. Favorites that have left the plan are handed back for review, never removed here.
        get().toast(said.text, said.tone, stale.length ? { label: REVIEW_FAVORITES, run: () => get().reviewFavorites(true) } : undefined);
        set({ schedule: await backend.schedule().catch(() => get().schedule) });
      } catch (err) {
        get().toast((err as Error).message, 'error');
      } finally {
        set({ busy: null });
      }
    },

    setOverrides(overrides) {
      const world = makeWorld(overrides);
      set({ overrides, world });
      persist();
      if (get().week) void get().build({ quiet: true });
    },

    collapseNotice: (v) => set({ noticeCollapsed: v }),

    openChat: (chatOpen) => set({ chatOpen }),

    async clearChat() {
      set({ chat: [] });
      persist();
      // The concierge forgets the conversation too; a change it was waiting to make is dropped.
      await get()
        .backend?.clearChat()
        .catch((err: Error) => get().toast(`Cleared here, but the concierge couldn’t be reset: ${err.message}`, 'warn'));
    },

    review(p) {
      const { request, week, profile, catalog, world } = get();
      let pending: Pending = p;
      if (p.request && !p.profile && request && week && profile && catalog) {
        const next: PlanRequest = { ...p.request, commitments: dedupeCommitments(p.request.commitments), sidelined: p.request.sidelined ?? [] };
        // A change to the fixed items is worked out again against the plan as it is now, so
        // only its own day moves, however long ago it was suggested.
        if (fixedChangeDays(request, next, catalog, world.tz) !== null) {
          if (sameFixedItems(request, next)) {
            get().toast('That suggestion wouldn’t change anything: everything in it is already on your plan.', 'info');
            return;
          }
          const w = replanFrom(ctxFor(next), week, request);
          pending = { ...p, request: next, week: w, diff: diffWeeks(week, w) };
        }
      }
      set({ pending, chatOpen: false });
    },

    memoryEvent(topic, fact) {
      void get().backend?.remember(topic, fact).catch(() => undefined);
    },

    async decide(id, approved) {
      const { backend } = get();
      if (!backend) return;
      // Mark the card answered right away, then let the agent resume.
      set({ chat: get().chat.map((m) => (m.approvals?.some((a) => a.id === id) ? { ...m, approvals: m.approvals.map((a) => (a.id === id ? { ...a, decided: approved } : a)) } : m)), busy: approved ? 'Updating your re:Invent schedule…' : null });
      try {
        const r = await backend.approve({ [id]: approved });
        set({ chat: [...get().chat, { role: 'agent' as const, text: r.reply, proposals: r.proposals, tools: r.tools, approvals: r.approvals, reservations: r.reservations, at: Date.now() }].slice(-40) });
        if (approved) set({ schedule: await backend.schedule().catch(() => get().schedule) });
      } catch (err) {
        get().toast((err as Error).message, 'error');
      } finally {
        set({ busy: null });
        persist();
      }
    },

    async askAgent(text) {
      const { backend } = get();
      if (!backend) return;
      const mine: ChatMessage = { role: 'you', text, at: Date.now() };
      set({ chat: [...get().chat, mine].slice(-40), chatOpen: true, busy: 'Thinking…' });
      try {
        const r = await backend.ask(text, { now: get().now(), here: get().currentPlace(), day: get().day });
        const reply: ChatMessage = { role: 'agent', text: r.reply || 'Done.', proposals: r.proposals, tools: r.tools, approvals: r.approvals, reservations: r.reservations, at: Date.now() };
        set({ chat: [...get().chat, reply].slice(-40) });
      } catch (err) {
        set({ chat: [...get().chat, { role: 'agent' as const, text: `I couldn’t do that: ${(err as Error).message}`, at: Date.now() }].slice(-40) });
      } finally {
        set({ busy: null });
        persist();
      }
    },

    async reset() {
      set({ profile: null, request: null, week: null, hints: null, onboarded: false, personaId: null, resumeText: '', view: 'setup', scores: new Map() });
      persist();
    },
  };
});

/** True when the profile gives the scorer something to match. */
export function hasInterests(p: Profile | null): boolean {
  return !!p && p.services.length + p.topics.length + p.areasOfInterest.length + p.goals.length > 0;
}

/** Helpers used by several views. */
export function dayOf(t: number, tz: string) {
  return localDate(t, tz);
}
export const at = (date: string, time: string, tz: string) => zonedToEpoch(date, time, tz);
export { emptyProfile };
