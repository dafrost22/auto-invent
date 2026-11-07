/**
 * The fixture document: fixed demo event, metadata, canonical key order, snapshot parsing,
 * validation and summary stats.
 */
import { baseCode } from './guardrail';
import { DAY_WINDOWS, toMinutes, weekdayOf } from './schedule';
import { TAG_FIELDS, type CatalogDocument, type Event, type FixtureMeta, type FixtureMode, type Session } from './types';

export const GENERATOR = 'build-demo-fixture@1';
export const DEMO_NOTICE = 'Demo mode: dummy data, not the real re:Invent 2026 catalog.';
export const DEFAULT_SEED = 2026;

export const DEMO_EVENT: Event = {
  eventId: 'reinvent2026-demo',
  name: 're:Invent 2026 (demo data)',
  eventType: 'AWS re:Invent',
  startDate: '2026-11-30T05:30:00.000-08:00',
  endDate: '2026-12-04T23:59:00.000-08:00',
  isOnline: false,
  timezone: 'America/Los_Angeles',
  timezoneAbbreviation: 'PT',
  timeFormat: '12 hour',
  address: { city: 'Las Vegas' },
  supportedLanguageCodes: ['en-US'],
  authenticationRequired: false,
};

export function makeMeta(opts: { mode: FixtureMode; seed: number; snapshotDate: string | null; generatedAt: string }): FixtureMeta {
  return {
    dummyData: true,
    notice: DEMO_NOTICE,
    generator: GENERATOR,
    mode: opts.mode,
    seed: opts.seed,
    snapshotDate: opts.snapshotDate,
    generatedAt: opts.generatedAt,
  };
}

/** Rebuild a session with a fixed key order, dropping undefined fields and empty arrays. */
export function canonicalSession(s: Session): Session {
  const out: Record<string, unknown> = {};
  const put = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value) && value.length === 0) return;
    out[key] = value;
  };
  put('sessionId', s.sessionId);
  put('abbreviation', s.abbreviation);
  put('title', s.title);
  put('abstract', s.abstract);
  put('type', s.type);
  put('level', s.level);
  put('venue', s.venue);
  put('room', s.room);
  put('isAllDaySession', s.isAllDaySession);
  put('isReservable', s.isReservable);
  put('seatAvailability', s.seatAvailability);
  if (s.sessionTime) {
    const t: Record<string, string> = {};
    for (const k of ['date', 'time', 'length', 'timezone'] as const) {
      const v = s.sessionTime[k];
      if (v !== undefined && v !== null) t[k] = v;
    }
    put('sessionTime', t);
  }
  put(
    'speakers',
    s.speakers?.filter((sp) => sp.name).map((sp) => ({ name: sp.name })),
  );
  for (const f of TAG_FIELDS) put(f, s[f]?.slice());
  return out as Session;
}

export function sortSessions(sessions: Session[]): Session[] {
  return sessions.slice().sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0));
}

export function buildCatalogDocument(opts: {
  mode: FixtureMode;
  seed: number;
  snapshotDate: string | null;
  generatedAt: string;
  sessions: Session[];
}): CatalogDocument {
  return {
    meta: makeMeta(opts),
    event: { ...DEMO_EVENT, address: { ...DEMO_EVENT.address }, supportedLanguageCodes: [...(DEMO_EVENT.supportedLanguageCodes ?? [])] },
    sessions: sortSessions(opts.sessions).map(canonicalSession),
  };
}

export const toJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

// ---------------------------------------------------------------------------
// Snapshot parsing (for --from)
// ---------------------------------------------------------------------------

/** Split a string holding one or more concatenated JSON values (e.g. `{...}{...}` or NDJSON). */
function splitConcatenatedJson(text: string): unknown[] {
  const values: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0 && start >= 0) {
        values.push(JSON.parse(text.slice(start, i + 1)));
        start = -1;
      }
    }
  }
  return values;
}

function collectSessions(value: unknown, out: Session[]): void {
  if (Array.isArray(value)) {
    for (const v of value) collectSessions(v, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.items)) collectSessions(obj.items, out);
  else if (Array.isArray(obj.sessions)) collectSessions(obj.sessions, out);
  else if (obj.session && typeof obj.session === 'object') collectSessions(obj.session, out);
  else if (typeof obj.sessionId === 'string' && typeof obj.title === 'string') out.push(obj as Session);
}

/**
 * Parse a catalog snapshot: an array of Session objects, `{ items: Session[] }` pages (as an
 * array, or concatenated one after another), or a mix. Duplicate sessionIds keep the first copy.
 */
export function parseSnapshot(text: string): Session[] {
  let values: unknown[];
  try {
    values = [JSON.parse(text)];
  } catch {
    values = splitConcatenatedJson(text);
  }
  const all: Session[] = [];
  for (const v of values) collectSessions(v, all);
  const seen = new Set<string>();
  return all.filter((s) => (seen.has(s.sessionId) ? false : (seen.add(s.sessionId), true)));
}

// ---------------------------------------------------------------------------
// Validation and stats
// ---------------------------------------------------------------------------

/** Repeat groups: sessions sharing a base abbreviation (DMO-SVL301-R, -R1, -R2 → DMO-SVL301). */
export function repeatGroups(sessions: readonly Session[]): Map<string, Session[]> {
  const groups = new Map<string, Session[]>();
  for (const s of sessions) {
    const code = s.abbreviation ?? s.sessionId;
    if (!/-R\d*$/i.test(code)) continue;
    const key = code.replace(/-R\d*$/i, '');
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  return groups;
}

/** Structural checks that hold in every mode. Returns a list of problems (empty when valid). */
export function validateSessions(sessions: readonly Session[], opts: { checkDayWindows: boolean }): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of sessions) {
    if (ids.has(s.sessionId)) problems.push(`duplicate sessionId ${s.sessionId}`);
    ids.add(s.sessionId);
    if (!s.sessionId.startsWith('DMO-')) problems.push(`sessionId without DMO prefix: ${s.sessionId}`);
    if (s.abbreviation && !s.abbreviation.startsWith('DMO-')) problems.push(`abbreviation without DMO prefix: ${s.abbreviation}`);
  }
  for (const [base, group] of repeatGroups(sessions)) {
    if (group.length < 2) problems.push(`repeat group ${base} has only ${group.length} instance`);
    const titles = new Set(group.map((s) => s.title));
    if (titles.size !== 1) problems.push(`repeat group ${base} has differing titles`);
    const bases = new Set(group.map((s) => baseCode(s.abbreviation ?? s.sessionId)));
    if (bases.size !== 1) problems.push(`repeat group ${base} has differing base abbreviations`);
  }
  const nonRepeatTitles = new Map<string, string>();
  for (const s of sessions) {
    if (s.isAllDaySession) continue;
    const key = baseCode(s.abbreviation ?? s.sessionId);
    const prev = nonRepeatTitles.get(s.title);
    if (prev !== undefined && prev !== key) problems.push(`title reused across different sessions: "${s.title}"`);
    nonRepeatTitles.set(s.title, key);
  }
  if (opts.checkDayWindows) {
    for (const s of sessions) {
      if (s.isAllDaySession) continue;
      const t = s.sessionTime;
      const w = DAY_WINDOWS.find((d) => d.date === t?.date);
      if (!t || !w || !t.time || !t.length) {
        problems.push(`${s.sessionId}: missing or out-of-event time`);
        continue;
      }
      const start = toMinutes(t.time);
      const end = start + Number(t.length);
      if (start < toMinutes(w.start) || end > toMinutes(w.end)) problems.push(`${s.sessionId}: ${t.date} ${t.time}+${t.length} outside ${w.start}–${w.end}`);
      if (s.venue && !w.venues.includes(s.venue)) problems.push(`${s.sessionId}: venue ${s.venue} not open on ${w.weekday}`);
      const minute = start % 60;
      if (minute !== 0 && minute !== 30 && !(s.type === 'Lightning talk' && (minute === 15 || minute === 45))) {
        problems.push(`${s.sessionId}: start ${t.time} off the grid`);
      }
    }
  }
  return problems;
}

const countBy = <T>(items: readonly T[], key: (t: T) => string | undefined) => {
  const out: Record<string, number> = {};
  for (const item of items) {
    const k = key(item) ?? '(none)';
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
};

export function summarize(sessions: readonly Session[]) {
  const groups = repeatGroups(sessions);
  const byDay: Record<string, number> = {};
  for (const s of sessions.slice().sort((a, b) => (a.sessionTime?.date ?? '').localeCompare(b.sessionTime?.date ?? ''))) {
    const d = s.sessionTime?.date;
    const k = d ? `${weekdayOf(d)} ${d}` : '(none)';
    byDay[k] = (byDay[k] ?? 0) + 1;
  }
  return {
    total: sessions.length,
    allDay: sessions.filter((s) => s.isAllDaySession).length,
    byDay,
    byVenue: countBy(sessions, (s) => s.venue),
    byType: countBy(sessions, (s) => s.type),
    byLevel: countBy(
      sessions.filter((s) => !s.isAllDaySession),
      (s) => s.level,
    ),
    bySeat: countBy(sessions, (s) => s.seatAvailability),
    repeatGroups: groups.size,
    repeatInstances: [...groups.values()].reduce((n, g) => n + g.length, 0),
    restricted: sessions.filter((s) => (s.experiences?.length ?? 0) > 0).length,
  };
}
