import type { BulkResult } from './api/types';
import type { Catalog, NormSession } from './catalog';
import type { SessionItem, WeekPlan } from './plan-types';
import type { Scored } from './scoring';

/** One slot to reserve: the planned session, and the backups to try if it's full. */
export type ReservationSlot = {
  sessionId: string;
  backups: string[];
  date: string;
  start: number;
  /** Higher goes first: must-sees, then the formats that fill fastest. */
  priority: number;
  why: string;
};

/** How fast each format fills on reservation day (prior years: hands-on and small rooms go first). */
const SCARCITY: Record<string, number> = {
  workshop: 9,
  "builders' session": 9,
  bootcamp: 8,
  lab: 8,
  'gamified learning': 7,
  'code talk': 6,
  'chalk talk': 5,
  'breakout session': 3,
  'innovation talk': 2,
  'lightning talk': 1,
};
const BAND: Record<string, number> = { veryLimited: 3, limited: 2, available: 1, unavailable: 0, walkUp: -10 };

const walkUp = (s: NormSession | undefined) => !!s && s.seat === 'walkUp';

/**
 * The order to reserve a plan in, with each slot's backups. Must-sees first, then the scarcest
 * formats and seat bands, then the attendee's own ranking. Walk-up sessions need no reservation.
 */
export function reservationList(week: WeekPlan, catalog: Catalog, scores: Map<string, Scored>, reserved: string[] = []): ReservationSlot[] {
  const already = new Set(reserved);
  // Before seating opens nothing is reservable yet; after, a session that isn't takes no reservation.
  const open = catalog.sessions.some((x) => x.reservable);
  const noSeat = (s: NormSession | undefined) => walkUp(s) || (open && !!s && !s.reservable);
  const slots: ReservationSlot[] = [];
  for (const d of week.days) {
    for (const i of d.items) {
      if (i.kind !== 'session') continue;
      const item = i as SessionItem;
      const s = catalog.byId.get(item.sessionId);
      if (!s || noSeat(s) || already.has(s.id)) continue;
      const scarcity = SCARCITY[s.type.toLowerCase()] ?? 4;
      const band = s.seat ? BAND[s.seat] ?? 0 : 0;
      const score = scores.get(s.id)?.score ?? 0;
      const priority = (item.anchor ? 1000 : 0) + scarcity * 20 + band * 10 + score * 10;
      const backups = item.planB.map((b) => b.sessionId).filter((id) => !noSeat(catalog.byId.get(id)) && !already.has(id));
      slots.push({
        sessionId: s.id,
        backups,
        date: d.date,
        start: s.start,
        priority,
        why: item.anchor ? 'Must-see' : scarcity >= 8 ? `${s.type}s fill fastest` : scarcity >= 5 ? `${s.type}s fill quickly` : 'In your plan',
      });
    }
  }
  return slots.sort((a, b) => b.priority - a.priority || a.start - b.start);
}

export type SlotOutcome = {
  sessionId: string;
  /** reserved: got the planned session; backup: got a Plan B; already: was already reserved;
   *  walk-up: doesn't take reservations; failed: nothing worked (see code). */
  outcome: 'reserved' | 'backup' | 'already' | 'walk-up' | 'failed';
  reservedId?: string;
  code?: string;
  conflictsWith?: string[];
  tried: string[];
};

export type ReserveRun = {
  /** Reservations are closed through the API (409), e.g. before October 8. */
  closed: boolean;
  message?: string;
  results: SlotOutcome[];
};

/**
 * Reserves a plan in priority order, falling back to each slot's backups when a session is full.
 * The attendee confirms the whole list once before this runs; it never runs unattended.
 * `reserve` sends 1–10 distinct ids per call (the API's limit) and returns the per-session result.
 */
export async function reservePlan(
  slots: ReservationSlot[],
  reserve: (ids: string[]) => Promise<BulkResult>,
  isClosed: (err: unknown) => boolean,
): Promise<ReserveRun> {
  const results = new Map<string, SlotOutcome>();
  const held = new Set<string>();
  const fullSlots: ReservationSlot[] = [];

  const settle = (slot: ReservationSlot, r: BulkResult, id: string, asBackup: boolean): 'ok' | 'full' | 'stop' => {
    const out = results.get(slot.sessionId)!;
    out.tried.push(id);
    if (r.successful.includes(id)) {
      held.add(id);
      Object.assign(out, { outcome: asBackup ? 'backup' : 'reserved', reservedId: id, code: undefined, conflictsWith: undefined });
      return 'ok';
    }
    const f = r.failed.find((x) => x.sessionId === id);
    const code = f?.code ?? 'other';
    if (code === 'alreadyScheduled') {
      held.add(id);
      Object.assign(out, { outcome: asBackup ? 'backup' : 'already', reservedId: id, code });
      return 'ok';
    }
    if (code === 'sessionNotReservable' && !asBackup) {
      Object.assign(out, { outcome: 'walk-up', code });
      return 'stop';
    }
    Object.assign(out, { outcome: 'failed', code, ...(f?.conflictsWith ? { conflictsWith: f.conflictsWith } : {}) });
    return code === 'sessionFull' ? 'full' : 'stop';
  };

  for (const s of slots) results.set(s.sessionId, { sessionId: s.sessionId, outcome: 'failed', tried: [] });

  try {
    // Planned sessions first, in priority order, 10 per request.
    for (let i = 0; i < slots.length; i += 10) {
      const chunk = slots.slice(i, i + 10);
      const r = await reserve(chunk.map((s) => s.sessionId));
      for (const s of chunk) if (settle(s, r, s.sessionId, false) === 'full') fullSlots.push(s);
    }
    // Then each full slot's backups, one at a time, until one sticks.
    for (const s of fullSlots) {
      for (const b of s.backups) {
        if (held.has(b)) continue;
        const r = await reserve([b]);
        if (settle(s, r, b, true) === 'ok') break;
      }
    }
  } catch (err) {
    if (isClosed(err)) {
      return {
        closed: true,
        message: 'Reservations aren’t open through the API yet (they open October 8, 2026). Reserve from your favorites in the re:Invent app until then.',
        results: [...results.values()],
      };
    }
    throw err;
  }
  return { closed: false, results: [...results.values()] };
}
