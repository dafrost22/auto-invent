import type { Catalog, NormSession } from './catalog';
import type {
  Commitment,
  Conflict,
  DayPlan,
  DayStats,
  MealItem,
  PlanBOption,
  PlanItem,
  PlanRequest,
  ProgramItem,
  SessionItem,
  TravelItem,
  WeekPlan,
} from './plan-types';
import { activeCommitments } from './commitments';
import type { Scored } from './scoring';
import { MIN, windowToEpochs, zonedToEpoch } from './time';
import { planLeg, stepsFor, type Leg, type PlaceRef } from './travel';
import { seatHold, type World } from './world';

/** Shared state for one planning run: world, catalog, scores, request and a leg cache. */
export class PlanContext {
  private legCache = new Map<string, Leg>();

  constructor(
    readonly world: World,
    readonly catalog: Catalog,
    readonly scores: Map<string, Scored>,
    readonly req: PlanRequest,
  ) {}

  leg(from: PlaceRef, to: PlaceRef, departAt: number, arriveBy?: number): Leg {
    const f = typeof from === 'string' ? from : `pt:${from.point.join(',')}`;
    const t = typeof to === 'string' ? to : `pt:${to.point.join(',')}`;
    const bucket = Math.floor(departAt / (15 * MIN));
    const late = arriveBy === undefined ? '' : Math.floor((arriveBy - departAt) / MIN);
    const key = `${f}|${t}|${bucket}|${late}`;
    let l = this.legCache.get(key);
    if (!l) {
      l = planLeg(this.world, from, to, departAt, this.req.travel, arriveBy);
      this.legCache.set(key, l);
    }
    return l;
  }

  /**
   * The leg between two places, leaving no earlier than `earliest` and arriving by `arriveBy`.
   * With time to spare, leaving later can catch a service that hasn't started yet (re:Play
   * shuttles run from 7 PM), so a cab is never chosen just because we only asked about the
   * earliest moment you could leave.
   */
  legWithin(from: PlaceRef, to: PlaceRef, earliest: number, arriveBy: number): Leg {
    const leg = this.leg(from, to, earliest, arriveBy);
    if (leg.mode !== 'cab' && !leg.late) return leg;
    for (let before = 90; before >= 15; before -= 5) {
      const dep = arriveBy - before * MIN;
      if (dep <= earliest) continue;
      const later = this.leg(from, to, dep, arriveBy);
      if (later.mode !== 'cab' && !later.late) return later;
    }
    return leg;
  }

  /**
   * The first leg of the day, arriving by `arriveBy`. You can leave the hotel whenever you like,
   * so a slower usual mode (the monorail, say) is judged by leaving earlier for it.
   */
  legFromStart(from: PlaceRef, to: PlaceRef, arriveBy: number): Leg {
    const leg = this.leg(from, to, arriveBy - 30 * MIN, arriveBy);
    const usual = this.req.travel.preferModes ?? [];
    const comfortableWalk = leg.mode === 'walk' && leg.minutes <= this.req.travel.maxWalkMin;
    if (usual.length === 0 || usual.includes(leg.mode) || comfortableWalk || leg.mode === 'stay') return leg;
    const earlier = this.leg(from, to, arriveBy - 45 * MIN, arriveBy);
    return usual.includes(earlier.mode) && !earlier.late ? earlier : leg;
  }

  /** Minutes to be at the door early, by format and seat band. */
  queueBuffer(s: NormSession): number {
    // You hold a seat: there's no walk-up line to beat, but an empty reserved seat goes to that line
    // shortly before the start. Be seated before then, whatever the arrive-early setting says.
    const held = this.req.reserved.includes(s.id) ? seatHold(this.world, s.start).arriveMin : 0;
    if (!this.req.queueBuffers) return held;
    const q = s.format?.queueBufferMin ?? { default: 5, walkUp: 10, veryLimited: 10 };
    if (held) return Math.max(q.default, held);
    // Before reserved seating opens the catalog has no seat data at all: use the normal buffer.
    if (s.seat === 'walkUp') return q.walkUp;
    if (s.seat === 'veryLimited' || s.seat === 'unavailable') return q.veryLimited;
    return q.default;
  }

  value(id: string): number {
    return this.scores.get(id)?.value ?? 0;
  }

  lunchWindow(date: string): [number, number] | null {
    const m = this.world.logistics.meals.find((x) => x.meal === 'lunch' && x.date === date);
    return m ? windowToEpochs(m, this.world.tz) : null;
  }

  breakfastWindow(date: string): { window: [number, number]; venues: string[] } | null {
    const m = this.world.logistics.meals.find((x) => x.meal === 'breakfast' && x.date === date);
    return m ? { window: windowToEpochs(m, this.world.tz), venues: m.venues } : null;
  }
}

// ---------------------------------------------------------------------------
// Day solve
// ---------------------------------------------------------------------------

type NodeKind = 'start' | 'end' | 'session' | 'commitment' | 'keynote';

type Node = {
  kind: NodeKind;
  key: string;
  start: number;
  end: number;
  place: PlaceRef;
  placeId: string;
  value: number;
  mandatory: boolean;
  counts: 0 | 1;
  buffer: number;
  session?: NormSession;
  commitment?: Commitment;
  keynoteId?: string;
  /** Live mode: can't leave the origin before its time. */
  strictStart?: boolean;
};

export type DaySolveInput = {
  date: string;
  /** Where and when the day starts (hotel at dayStart, or "here, now" in live mode). */
  origin: { place: PlaceRef; time: number | null };
  mandatorySessions: NormSession[];
  commitments: Commitment[];
  /** Repeat groups already used elsewhere (and not allowed today). */
  usedGroups: Set<string>;
  /** Only consider sessions starting at or after this instant (live mode). */
  notBefore?: number;
};

export type DaySolveResult = { day: DayPlan; chosenGroups: string[]; conflicts: Conflict[] };

const NEG = -1e15;

export function solveDay(ctx: PlanContext, input: DaySolveInput): DaySolveResult {
  const { world, req } = ctx;
  const tz = world.tz;
  const { date } = input;
  const dayStart = Math.max(zonedToEpoch(date, req.dayStart, tz), input.notBefore ?? -Infinity);
  const dayEnd = zonedToEpoch(date, req.dayEnd, tz);
  const conflicts: Conflict[] = [];
  const warnings: string[] = [];

  // Program blocks today: in-person keynotes are mandatory, virtual ones black out session time.
  const blocks = world.logistics.program.filter((b) => b.date === date);
  const keynotes = blocks.filter((b) => b.kind === 'keynote');
  const blackouts: Array<[number, number]> = [];
  const keynoteNodes: Node[] = [];
  const keynoteMode = (id: string) => req.keynoteOverrides?.[id] ?? req.keynotes;
  for (const k of keynotes) {
    const [s, e] = windowToEpochs(k, tz);
    if (input.notBefore !== undefined && s < input.notBefore) continue;
    if (keynoteMode(k.id) === 'in-person') {
      keynoteNodes.push({
        kind: 'keynote',
        key: `kn:${k.id}`,
        start: s,
        end: e,
        place: k.locations[0] ?? 'venetian',
        placeId: k.locations[0] ?? 'venetian',
        value: 0,
        mandatory: true,
        counts: 0,
        buffer: 20,
        keynoteId: k.id,
      });
    } else if (keynoteMode(k.id) === 'virtual') blackouts.push([s, e]);
  }

  const originPlaceId = typeof input.origin.place === 'string' ? input.origin.place : input.origin.place.id;
  const startNode: Node = {
    kind: 'start',
    key: 'start',
    start: input.origin.time ?? dayStart,
    end: input.origin.time ?? dayStart,
    place: input.origin.place,
    placeId: originPlaceId,
    value: 0,
    mandatory: true,
    counts: 0,
    buffer: 0,
    strictStart: input.origin.time !== null,
  };

  const mandatory: Node[] = [
    ...input.mandatorySessions.map((s) => sessionNode(ctx, s, true)),
    ...input.commitments.map<Node>((c) => ({
      kind: 'commitment',
      key: `cm:${c.id}`,
      start: c.start,
      end: c.end,
      place: c.placeId,
      placeId: c.placeId,
      value: 0,
      mandatory: true,
      counts: 0,
      buffer: commitmentBuffer(c),
      commitment: c,
    })),
    ...keynoteNodes,
  ].sort((a, b) => a.start - b.start);

  // Drop mandatory items that can't coexist with an earlier one (and report it).
  const kept: Node[] = [];
  for (const m of mandatory) {
    const prev = kept[kept.length - 1];
    if (prev && prev.end > m.start) {
      const loser = m.kind === 'keynote' ? m : prev.kind === 'keynote' ? prev : m;
      if (loser === prev) kept.pop();
      const winner = loser === prev ? m : prev;
      conflicts.push({
        kind: m.kind === 'commitment' || prev.kind === 'commitment' ? 'commitment-overlap' : 'anchor-clash',
        message: `${labelOf(ctx, prev)} and ${labelOf(ctx, m)} can't both happen (including travel time). Kept ${labelOf(ctx, winner)}.`,
        ids: [prev.key, m.key],
        date,
        kept: winner.key,
        dropped: loser.key,
      });
      if (loser === prev) kept.push(m);
      continue;
    }
    kept.push(m);
  }

  const endNode: Node = {
    kind: 'end',
    key: 'end',
    start: Number.MAX_SAFE_INTEGER,
    end: Number.MAX_SAFE_INTEGER,
    place: req.hotelId,
    placeId: req.hotelId,
    value: 0,
    mandatory: true,
    counts: 0,
    buffer: 0,
  };

  // Candidates: today's sessions that fit the window, aren't used elsewhere, and matter.
  const takenIds = new Set(kept.filter((n) => n.session).map((n) => n.session!.id));
  const candidates = ctx.catalog.sessions
    .filter(
      (s) =>
        s.date === date &&
        !s.allDay &&
        s.venueId !== null &&
        !takenIds.has(s.id) &&
        !input.usedGroups.has(s.groupKey) &&
        !req.banned.includes(s.id) &&
        !(req.sidelined ?? []).includes(s.id) &&
        s.start >= dayStart &&
        s.end <= Math.max(dayEnd, dayStart) &&
        (ctx.scores.get(s.id)?.tier ?? 'skip') !== 'skip' &&
        !blackouts.some(([bs, be]) => s.start < be && s.end > bs),
    )
    .sort((a, b) => ctx.value(b.id) - ctx.value(a.id))
    .slice(0, 220)
    .map((s) => sessionNode(ctx, s, false));

  const nodes = [startNode, ...kept, ...candidates, endNode].sort(
    (a, b) => (a.kind === 'start' ? -1 : b.kind === 'start' ? 1 : a.kind === 'end' ? 1 : b.kind === 'end' ? -1 : a.start - b.start || a.end - b.end),
  );
  const n = nodes.length;
  const mandatorySessionCount = kept.filter((k) => k.counts).length;
  const cap = Math.max(req.maxSessionsPerDay, mandatorySessionCount);
  const lunch = req.lunch ? ctx.lunchWindow(date) : null;

  // nextMandatory[i] = index of the first mandatory node after i (you can't skip it).
  const nextMandatory = new Array<number>(n).fill(n - 1);
  for (let i = n - 2; i >= 0; i--) nextMandatory[i] = nodes[i + 1]!.mandatory ? i + 1 : nextMandatory[i + 1]!;

  // dp[i][c][l]: best value of a chain ending at node i having scheduled c sessions, with lunch l.
  const S = (cap + 1) * 2;
  const dp = new Float64Array(n * S).fill(NEG);
  const back = new Int32Array(n * S).fill(-1);
  const idx = (i: number, c: number, l: number) => i * S + c * 2 + l;
  dp[idx(0, 0, 0)] = 0;

  for (let i = 0; i < n; i++) {
    const ni = nodes[i]!;
    const lim = nextMandatory[i]!;
    for (let c = 0; c <= cap; c++) {
      for (let l = 0; l < 2; l++) {
        const cur = dp[idx(i, c, l)]!;
        if (cur <= NEG) continue;
        for (let j = i + 1; j <= lim; j++) {
          const nj = nodes[j]!;
          const c2 = c + nj.counts;
          if (c2 > cap) continue;
          const t = transition(ctx, ni, nj);
          if (!t) continue;
          let l2 = l;
          if (!l && lunch && lunchFits(ni, t.freeUntil, lunch, req.lunchMinutes)) l2 = 1;
          let v = cur + nj.value - t.cost;
          if (nj.kind === 'end') v += req.lunch && lunch ? (l2 ? 3 : -3) : 0;
          const k = idx(j, c2, l2);
          if (v > dp[k]!) {
            dp[k] = v;
            back[k] = idx(i, c, l);
          }
        }
      }
    }
  }

  // Best terminal state.
  let bestK = -1;
  let bestV = NEG;
  for (let c = 0; c <= cap; c++)
    for (let l = 0; l < 2; l++) {
      const k = idx(n - 1, c, l);
      if (dp[k]! > bestV) {
        bestV = dp[k]!;
        bestK = k;
      }
    }

  const chain: Node[] = [];
  let hadLunch = false;
  if (bestK >= 0) {
    hadLunch = bestK % 2 === 1;
    for (let k = bestK; k >= 0; k = back[k]!) chain.push(nodes[Math.floor(k / S)]!);
    chain.reverse();
  } else {
    warnings.push('Could not build a feasible day around your fixed commitments. Check them for clashes.');
    chain.push(startNode, ...kept, endNode);
  }

  const virtualKeynotes = keynotes.filter((k) => keynoteMode(k.id) === 'virtual').map((k) => k.id);
  const day = buildDay(ctx, date, chain, virtualKeynotes, lunch, hadLunch, warnings);
  const chosenGroups = chain.filter((c) => c.session).map((c) => c.session!.groupKey);
  return { day, chosenGroups, conflicts };
}

function sessionNode(ctx: PlanContext, s: NormSession, mandatory: boolean): Node {
  return {
    kind: 'session',
    key: s.id,
    start: s.start,
    end: s.end,
    place: s.venueId ?? ctx.req.hotelId,
    placeId: s.venueId ?? ctx.req.hotelId,
    value: mandatory ? 0 : ctx.value(s.id),
    mandatory,
    counts: 1,
    buffer: ctx.queueBuffer(s),
    session: s,
  };
}

/**
 * Cost of going i → j and the free time before you must leave (for lunch). Null if a
 * candidate can't be reached in time. Two fixed items are always connected; a tight
 * connection between them just costs a lot and is flagged in the day's warnings.
 */
function transition(ctx: PlanContext, i: Node, j: Node): { cost: number; freeUntil: number } | null {
  if (j.kind === 'end') {
    const leg = ctx.leg(i.place, j.place, i.end);
    return { cost: ctx.req.travelWeight * leg.minutes + (leg.mode === 'cab' ? 2 : 0), freeUntil: Number.MAX_SAFE_INTEGER };
  }
  const arriveBy = j.start - j.buffer * MIN;
  if (i.kind === 'start') {
    const leg = ctx.legFromStart(i.place, j.place, arriveBy);
    const leave = arriveBy - leg.minutes * MIN;
    const earliest = i.strictStart ? i.end : i.end - 90 * MIN;
    if (leave < earliest) return j.mandatory ? { cost: 50, freeUntil: arriveBy } : null;
    // From the hotel you can always leave earlier, so free time is at the destination.
    return { cost: legCost(ctx, leg, i, j), freeUntil: arriveBy };
  }
  if (i.end > arriveBy && !(j.mandatory && i.mandatory)) return null;
  const leg = ctx.legWithin(i.place, j.place, i.end, arriveBy);
  const leave = arriveBy - leg.minutes * MIN;
  if (leave < i.end) return i.mandatory && j.mandatory ? { cost: 50, freeUntil: i.end } : null;
  // A cab is only for must-sees and fixed commitments, never to squeeze in an optional session.
  if (leg.mode === 'cab' && !j.mandatory) return null;
  return { cost: legCost(ctx, leg, i, j), freeUntil: leave };
}

function legCost(ctx: PlanContext, leg: Leg, i: Node, j: Node): number {
  const r = ctx.req;
  let cost = r.travelWeight * leg.minutes;
  if (i.placeId !== j.placeId && i.kind !== 'start') cost += r.hopPenalty;
  if (leg.mode === 'cab') cost += 4;
  if (leg.late) cost += 50;
  if (leg.mode === 'walk' && leg.minutes > r.travel.maxWalkMin) cost += (leg.minutes - r.travel.maxWalkMin) * 0.2;
  return cost;
}

function feasible(ctx: PlanContext, a: Node, b: Node): boolean {
  const arriveBy = b.start - b.buffer * MIN;
  if (a.end > arriveBy) return false;
  const leg = ctx.legWithin(a.place, b.place, a.end, arriveBy);
  return a.end + leg.minutes * MIN <= arriveBy + 5 * MIN;
}

function lunchFits(i: Node, freeUntil: number, lunch: [number, number], minutes: number): boolean {
  const from = i.kind === 'start' ? lunch[0] : Math.max(i.end, lunch[0]);
  const to = Math.min(freeUntil, lunch[1]);
  return to - from >= minutes * MIN;
}

function labelOf(ctx: PlanContext, n: Node): string {
  if (n.session) return `“${n.session.title}”`;
  if (n.commitment) return `“${n.commitment.title}”`;
  if (n.keynoteId) return 'the keynote';
  return n.key;
}

// ---------------------------------------------------------------------------
// Build the item list for a chain
// ---------------------------------------------------------------------------

function buildDay(
  ctx: PlanContext,
  date: string,
  chain: Node[],
  virtualKeynoteIds: string[],
  lunch: [number, number] | null,
  hadLunch: boolean,
  warnings: string[],
): DayPlan {
  const { world, req } = ctx;
  const items: PlanItem[] = [];
  const stops = chain.filter((n) => n.kind !== 'start' && n.kind !== 'end');
  const start = chain[0]!;
  const live = !!start.strictStart;
  if (stops.length === 0) return { date, items, stats: statsFor(ctx, items), warnings };

  // Decide where lunch goes: the first gap in the chain with room inside the lunch window.
  let lunchAt: { pair: number; from: number; to: number; placeId: string } | null = null;
  if (hadLunch && lunch) {
    for (let k = 0; k < chain.length - 1 && !lunchAt; k++) {
      const a = chain[k]!;
      const b = chain[k + 1]!;
      if (a.kind === 'start') {
        if (b.kind === 'end') continue;
        const arriveBy = b.start - b.buffer * MIN;
        const to = Math.min(arriveBy, lunch[1]);
        const from = Math.max(lunch[0], to - (req.lunchMinutes + 15) * MIN);
        if (to - from >= req.lunchMinutes * MIN) lunchAt = { pair: k, from, to, placeId: b.placeId };
      } else {
        const arriveBy = b.kind === 'end' ? Number.MAX_SAFE_INTEGER : b.start - b.buffer * MIN;
        const leg = b.kind === 'end' ? ctx.leg(a.place, b.place, a.end) : ctx.legWithin(a.place, b.place, a.end, arriveBy);
        const leave = b.kind === 'end' ? Number.MAX_SAFE_INTEGER : arriveBy - Math.ceil(leg.minutes) * MIN;
        const from = Math.max(a.end, lunch[0]);
        const to = Math.min(leave, lunch[1], from + (req.lunchMinutes + 15) * MIN);
        if (to - from >= req.lunchMinutes * MIN) lunchAt = { pair: k, from, to, placeId: a.placeId };
      }
    }
  }

  // Breakfast: at your hotel before you leave when it serves breakfast (the venue hotels do),
  // otherwise before the first stop, at its venue, if that venue serves it.
  const first = stops[0]!;
  const bf = req.breakfast && !live ? ctx.breakfastWindow(date) : null;
  let breakfast: MealItem | null = null;
  const fromHotel = start.placeId === req.hotelId;
  if (bf && lunchAt?.pair !== 0) {
    const arriveBy = first.start - first.buffer * MIN;
    if (fromHotel && bf.venues.includes(req.hotelId)) {
      const leg = ctx.legFromStart(start.place, first.place, arriveBy);
      const end = Math.min(arriveBy - Math.ceil(leg.minutes) * MIN, bf.window[1]);
      const bStart = Math.max(bf.window[0], end - 30 * MIN);
      if (end - bStart >= 15 * MIN) {
        breakfast = { kind: 'meal', id: `meal:breakfast:${date}`, meal: 'breakfast', start: bStart, end, placeId: req.hotelId, boxed: false };
      }
    } else if (bf.venues.includes(first.placeId)) {
      const bStart = Math.max(bf.window[0], arriveBy - 30 * MIN);
      if (arriveBy - bStart >= 15 * MIN && bStart < bf.window[1]) {
        breakfast = { kind: 'meal', id: `meal:breakfast:${date}`, meal: 'breakfast', start: bStart, end: arriveBy, placeId: first.placeId, boxed: false };
      }
    }
  }
  const breakfastAtHotel = !!breakfast && fromHotel && breakfast.placeId === req.hotelId;

  for (let k = 0; k < chain.length - 1; k++) {
    const a = chain[k]!;
    const b = chain[k + 1]!;

    if (a.kind === 'start') {
      const target = breakfast && !breakfastAtHotel ? breakfast.start : lunchAt?.pair === 0 ? lunchAt.from : b.start - b.buffer * MIN;
      const leg = ctx.legFromStart(a.place, b.place, target);
      const leave = target - Math.ceil(leg.minutes) * MIN;
      if (!live && a.placeId === req.hotelId) {
        items.push({ kind: 'hotel', id: `hotel:leave:${date}`, at: 'leave', time: leave, start: leave, end: leave, placeId: a.placeId });
      }
      if (leg.mode !== 'stay') pushTravel(items, ctx, leg, leave, target, date, k);
      if (breakfast) items.push(breakfast);
      if (lunchAt?.pair === 0) {
        items.push({ kind: 'meal', id: `meal:lunch:${date}`, meal: 'lunch', start: lunchAt.from, end: lunchAt.to, placeId: lunchAt.placeId, boxed: false });
      }
      continue;
    }

    items.push(itemFor(ctx, a));
    let arriveBy = b.kind === 'end' ? undefined : b.start - b.buffer * MIN;
    let leg = arriveBy === undefined ? ctx.leg(a.place, b.place, a.end) : ctx.legWithin(a.place, b.place, a.end, arriveBy);
    // A party's grace (a negative buffer) is for when you can't make the doors, like re:Play's
    // shuttles. With time to spare, arrive as it starts, the same way, rather than wait to leave.
    if (arriveBy !== undefined && b.buffer < 0) {
      const onTime = ctx.legWithin(a.place, b.place, a.end, b.start);
      if (!onTime.late && (onTime.mode !== 'cab' || leg.mode === 'cab') && a.end + Math.ceil(onTime.minutes) * MIN <= b.start) {
        arriveBy = b.start;
        leg = onTime;
      }
    }
    if (lunchAt?.pair === k) {
      items.push({ kind: 'meal', id: `meal:lunch:${date}`, meal: 'lunch', start: lunchAt.from, end: lunchAt.to, placeId: lunchAt.placeId, boxed: false });
    }
    const depart =
      arriveBy === undefined
        ? Math.max(a.end, lunchAt?.pair === k ? lunchAt.to : a.end)
        : Math.max(a.end, arriveBy - Math.ceil(leg.minutes) * MIN);
    if (leg.mode !== 'stay') {
      pushTravel(items, ctx, leg, depart, depart + Math.ceil(leg.minutes) * MIN, date, k);
    }
    if (arriveBy !== undefined && (leg.late || a.end + leg.minutes * MIN > arriveBy + 60_000)) {
      warnings.push(`Tight connection to ${labelOf(ctx, b)}: you'll likely be a few minutes late.`);
    }
    if (b.kind === 'end') {
      const back = depart + (leg.mode === 'stay' ? 0 : Math.ceil(leg.minutes) * MIN);
      items.push({ kind: 'hotel', id: `hotel:return:${date}`, at: 'return', time: back, start: back, end: back, placeId: req.hotelId });
    }
  }

  if (req.lunch && lunch && !lunchAt && !live) {
    // Too packed to sit down: grab a boxed lunch at the session in progress around noon.
    const around = items.find((i) => i.kind === 'session' && i.end >= lunch[0] && i.end <= lunch[1]) as SessionItem | undefined;
    if (around) {
      items.push({ kind: 'meal', id: `meal:lunch:${date}`, meal: 'lunch', start: around.end, end: around.end, placeId: around.placeId, boxed: true });
      warnings.push('No time for a sit-down lunch: grab a boxed lunch on the way.');
    }
  }

  // Virtual keynotes: watch wherever you are.
  for (const id of virtualKeynoteIds) {
    const b = world.logistics.program.find((p) => p.id === id);
    if (!b) continue;
    const [s, e] = windowToEpochs(b, world.tz);
    const at = [...items].reverse().find((i) => i.end <= s && 'placeId' in i && i.placeId) as { placeId: string } | undefined;
    const pi: ProgramItem = {
      kind: 'program',
      id: `program:${id}`,
      blockId: id,
      programKind: 'keynote',
      title: `${b.title} (stream it from wherever you are)`,
      start: s,
      end: e,
      placeId: at?.placeId ?? null,
      virtual: true,
    };
    items.push(pi);
  }

  items.sort((a, b) => a.start - b.start || order(a) - order(b));
  return { date, items, stats: statsFor(ctx, items), warnings: [...new Set(warnings)] };
}

const ORDER: Record<PlanItem['kind'], number> = { hotel: 0, travel: 1, meal: 2, program: 3, commitment: 4, session: 5 };
function order(i: PlanItem): number {
  if (i.kind === 'hotel') return i.at === 'leave' ? -1 : 9;
  return ORDER[i.kind];
}

function pushTravel(items: PlanItem[], ctx: PlanContext, leg: Leg, leave: number, arrive: number, date: string, k: number) {
  const t: TravelItem = {
    kind: 'travel',
    id: `travel:${date}:${k}:${leg.from}->${leg.to}`,
    start: leave,
    end: leave + Math.ceil(leg.minutes) * MIN,
    leaveBy: leave,
    arriveBy: arrive,
    leg,
    steps: stepsFor(ctx.world, leg.walkKm),
  };
  items.push(t);
}

function itemFor(ctx: PlanContext, n: Node): PlanItem {
  if (n.session) {
    const s = n.session;
    const sc = ctx.scores.get(s.id);
    const group = ctx.catalog.groups.get(s.groupKey) ?? [];
    const it: SessionItem = {
      kind: 'session',
      id: `session:${s.id}`,
      sessionId: s.id,
      start: s.start,
      end: s.end,
      placeId: n.placeId,
      tier: sc?.tier ?? 'nice',
      score: sc?.score ?? 0,
      reasons: sc?.reasons ?? [],
      anchor: ctx.req.anchors.includes(s.id) || (n.mandatory && !ctx.req.reserved.includes(s.id)),
      reserved: ctx.req.reserved.includes(s.id),
      arriveBy: s.start - n.buffer * MIN,
      planB: [],
      otherInstances: group.filter((id) => id !== s.id),
    };
    return it;
  }
  if (n.commitment) {
    const c = n.commitment;
    return { kind: 'commitment', id: `commitment:${c.id}`, commitmentId: c.id, title: c.title, start: c.start, end: c.end, placeId: c.placeId, commitmentKind: c.kind };
  }
  const b = ctx.world.logistics.program.find((p) => p.id === n.keynoteId);
  return { kind: 'program', id: `program:${n.keynoteId}`, blockId: n.keynoteId ?? '', programKind: 'keynote', title: b?.title ?? 'Keynote', start: n.start, end: n.end, placeId: n.placeId, virtual: false };
}

export function statsFor(ctx: PlanContext, items: PlanItem[]): DayStats {
  let walkKm = 0;
  let travelMin = 0;
  let cabLegs = 0;
  const venues = new Set<string>();
  let sessions = 0;
  for (const i of items) {
    if (i.kind === 'travel') {
      walkKm += i.leg.walkKm;
      travelMin += i.leg.minutes;
      if (i.leg.mode === 'cab') cabLegs++;
    } else if (i.kind === 'session') {
      sessions++;
      venues.add(i.placeId);
      walkKm += 0.35; // getting around inside a venue adds up
    }
  }
  return {
    sessions,
    walkKm: Math.round(walkKm * 10) / 10,
    steps: stepsFor(ctx.world, walkKm),
    travelMin: Math.round(travelMin),
    venues: [...venues],
    cabLegs,
  };
}

// ---------------------------------------------------------------------------
// Week solve
// ---------------------------------------------------------------------------

export function planWeek(ctx: PlanContext): WeekPlan {
  const { req, catalog, world } = ctx;
  const tz = world.tz;
  const conflicts: Conflict[] = [];
  const anchorMoves: Record<string, string> = {};
  const usedGroups = new Set<string>();

  // 1. Fixed items: reservations and commitments. A session the attendee set aside for a
  // clashing pick isn't planned: the seat stays theirs, the plan just doesn't route to it.
  const sidelined = new Set(req.sidelined ?? []);
  const mandatoryByDay = new Map<string, NormSession[]>(req.days.map((d) => [d, []]));
  for (const id of req.reserved) {
    const s = catalog.byId.get(id);
    if (!s || sidelined.has(id)) continue;
    mandatoryByDay.get(s.date)?.push(s);
    usedGroups.add(s.groupKey);
  }
  const commitmentsByDay = new Map<string, Commitment[]>(req.days.map((d) => [d, []]));
  for (const c of activeCommitments(req.commitments)) {
    const d = commitmentDay(req, tz, c);
    if (d) commitmentsByDay.get(d)!.push(c);
  }

  // 2. Anchors: place each, trying its repeats if the first choice clashes. Must-sees without a
  // time yet can't be placed; sync keeps them as favorites until the catalog gives them one.
  const untimed = new Set(catalog.untimed);
  const anchors = req.anchors
    .filter((id) => !untimed.has(id))
    .map((id) => catalog.byId.get(id) ?? (conflicts.push({ kind: 'unknown-session', message: `Must-see ${id} isn't in the catalog.`, ids: [id] }), undefined))
    .filter((s): s is NormSession => !!s && !req.reserved.includes(s.id))
    .sort((a, b) => (catalog.groups.get(a.groupKey)?.length ?? 1) - (catalog.groups.get(b.groupKey)?.length ?? 1) || a.start - b.start);

  for (const a of anchors) {
    if (usedGroups.has(a.groupKey)) continue;
    // A set-aside instance is skipped, but its repeats can still be placed.
    const instances = [a, ...(catalog.groups.get(a.groupKey) ?? []).filter((id) => id !== a.id).map((id) => catalog.byId.get(id)!)]
      .filter((s) => s && req.days.includes(s.date) && !sidelined.has(s.id));
    if (instances.length === 0) continue;
    const fit =
      instances.find((s) => fitsDay(ctx, s, mandatoryByDay.get(s.date) ?? [], commitmentsByDay.get(s.date) ?? [], true)) ??
      instances.find((s) => fitsDay(ctx, s, mandatoryByDay.get(s.date) ?? [], commitmentsByDay.get(s.date) ?? [], false));
    if (fit) {
      mandatoryByDay.get(fit.date)!.push(fit);
      usedGroups.add(fit.groupKey);
      if (fit.id !== a.id) anchorMoves[a.id] = fit.id;
    } else {
      conflicts.push({
        kind: 'anchor-clash',
        message: `Your must-see “${a.title}” clashes with other fixed items${instances.length > 1 ? ' at every time it runs' : ''}. Pick which to keep.`,
        ids: [a.id],
        date: a.date,
      });
    }
  }

  // 3. Solve days, most constrained first, so short days get first pick of repeats.
  const candidateCount = (d: string) => catalog.sessions.filter((s) => s.date === d && !s.allDay).length;
  const order = [...req.days].sort((a, b) => candidateCount(a) - candidateCount(b));
  const results = new Map<string, DayPlan>();
  for (const date of order) {
    const r = solveDay(ctx, {
      date,
      origin: { place: req.hotelId, time: null },
      mandatorySessions: mandatoryByDay.get(date) ?? [],
      commitments: commitmentsByDay.get(date) ?? [],
      usedGroups,
    });
    for (const g of r.chosenGroups) usedGroups.add(g);
    conflicts.push(...r.conflicts);
    results.set(date, r.day);
  }
  const days = req.days.map((d) => results.get(d)!).filter(Boolean);
  for (const d of days) attachPlanB(ctx, d);

  // 4. Watch later: recorded sessions you'd want that didn't make it.
  const scheduled = new Set(days.flatMap((d) => d.items.filter((i) => i.kind === 'session').map((i) => (i as SessionItem).sessionId)));
  const scheduledGroups = new Set([...scheduled].map((id) => catalog.byId.get(id)?.groupKey));
  const seen = new Set<string>();
  const watchLater = catalog.sessions
    .filter((s) => s.format?.recorded && !scheduledGroups.has(s.groupKey) && ['must', 'want'].includes(ctx.scores.get(s.id)?.tier ?? ''))
    .sort((a, b) => ctx.value(b.id) - ctx.value(a.id))
    .filter((s) => (seen.has(s.groupKey) ? false : (seen.add(s.groupKey), true)))
    .slice(0, 20)
    .map((s) => s.id);

  const totals = days.reduce(
    (t, d) => ({ sessions: t.sessions + d.stats.sessions, walkKm: t.walkKm + d.stats.walkKm, steps: t.steps + d.stats.steps }),
    { sessions: 0, walkKm: 0, steps: 0 },
  );
  totals.walkKm = Math.round(totals.walkKm * 10) / 10;
  return { generatedAt: Date.now(), request: req, days, conflicts, anchorMoves, watchLater, totals };
}

/** The planned day a commitment falls on, if any. */
export function commitmentDay(req: PlanRequest, tz: string, c: Commitment): string | undefined {
  return req.days.find((day) => {
    const s = zonedToEpoch(day, '00:00', tz);
    return c.start >= s && c.start < s + 24 * 60 * MIN;
  });
}

const stable = (v: unknown): string =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v) ?? 'null'
    : Array.isArray(v)
      ? `[${v.map(stable).join(',')}]`
      : `{${Object.keys(v as object)
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
          .join(',')}}`;

/** Everything in a request except the fixed items an attendee adds, removes and switches between. */
const planningKey = (req: PlanRequest): string => {
  const { commitments: _c, sidelined: _s, ...rest } = req;
  return stable(rest);
};

/**
 * The days a change touches, when the only difference between two requests is their fixed
 * items: commitments added, removed, moved or switched, and sessions set aside or brought back.
 * Null when anything else differs (must-sees, preferences, days…), which needs a full re-plan.
 */
export function fixedChangeDays(base: PlanRequest, next: PlanRequest, catalog: Catalog, tz: string): string[] | null {
  if (planningKey(base) !== planningKey(next)) return null;
  const days = new Set<string>();
  const sig = (c: Commitment) => [c.title, c.start, c.end, c.placeId, c.kind].join('|');
  const a = new Map(activeCommitments(base.commitments).map((c) => [c.id, c]));
  const b = new Map(activeCommitments(next.commitments).map((c) => [c.id, c]));
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id);
    const y = b.get(id);
    if (x && y && sig(x) === sig(y)) continue;
    for (const c of [x, y]) {
      const d = c && commitmentDay(next, tz, c);
      if (d) days.add(d);
    }
  }
  const sa = new Set(base.sidelined ?? []);
  const sb = new Set(next.sidelined ?? []);
  for (const id of new Set([...sa, ...sb])) {
    if (sa.has(id) === sb.has(id)) continue;
    const d = catalog.byId.get(id)?.date;
    if (d && next.days.includes(d)) days.add(d);
  }
  return [...days];
}

/** Whether two requests hold the same fixed items in the same state: nothing added, removed, switched or set aside. */
export function sameFixedItems(a: PlanRequest, b: PlanRequest): boolean {
  const byId = (list: Commitment[]) => stable([...list].sort((x, y) => x.id.localeCompare(y.id)));
  const aside = (r: PlanRequest) => stable([...(r.sidelined ?? [])].sort());
  return byId(a.commitments) === byId(b.commitments) && aside(a) === aside(b);
}

/** How strongly a re-planned day holds on to the sessions it already had. */
const STICKY_VALUE = 100;

/** The day a conflict is on, for plans saved before conflicts recorded it. */
export function conflictDay(c: Conflict, req: PlanRequest, catalog: Catalog, tz: string): string | undefined {
  if (c.date) return c.date;
  for (const id of c.ids) {
    if (id.startsWith('cm:')) {
      const cm = req.commitments.find((x) => x.id === id.slice(3));
      const d = cm && commitmentDay(req, tz, cm);
      if (d) return d;
    } else {
      const d = catalog.byId.get(id)?.date;
      if (d) return d;
    }
  }
  return undefined;
}

/**
 * Re-plans only the given days and leaves every other day exactly as it was. Adding an evening
 * event on Monday must not reshuffle Tuesday. A re-planned day keeps the sessions it had
 * wherever they still fit, so only what the change displaces moves.
 */
export function replanDays(ctx: PlanContext, prev: WeekPlan, dates: string[]): WeekPlan {
  const { req, catalog, world } = ctx;
  const tz = world.tz;
  const sidelined = new Set(req.sidelined ?? []);
  const target = new Set(dates.filter((d) => req.days.includes(d)));
  const sessionsOf = (d: DayPlan | undefined) => (d?.items ?? []).filter((i): i is SessionItem => i.kind === 'session');

  // Repeats already used on the days that stay as they are.
  const usedGroups = new Set<string>();
  const placedGroups = new Set<string>();
  for (const d of prev.days) {
    for (const i of sessionsOf(d)) {
      const g = catalog.byId.get(i.sessionId)?.groupKey;
      if (!g) continue;
      placedGroups.add(g);
      if (!target.has(d.date)) usedGroups.add(g);
    }
  }
  for (const id of req.reserved) {
    const s = catalog.byId.get(id);
    if (s && !sidelined.has(id) && !target.has(s.date)) usedGroups.add(s.groupKey);
  }

  const candidateCount = (d: string) => catalog.sessions.filter((s) => s.date === d && !s.allDay).length;
  const results = new Map<string, DayPlan>();
  const conflicts: Conflict[] = [];
  for (const date of [...target].sort((a, b) => candidateCount(a) - candidateCount(b))) {
    const before = sessionsOf(prev.days.find((d) => d.date === date));
    const mandatory = new Map<string, NormSession>();
    const fix = (id: string) => {
      const s = catalog.byId.get(id);
      if (s && s.date === date && !sidelined.has(id) && !req.banned.includes(id)) mandatory.set(id, s);
    };
    for (const id of req.reserved) fix(id);
    for (const i of before) if (i.anchor) fix(i.sessionId);
    // A must-see coming back to this day: it had clashed or been set aside, so it isn't placed anywhere.
    for (const id of req.anchors) {
      const s = catalog.byId.get(id);
      if (s && !placedGroups.has(s.groupKey) && !usedGroups.has(s.groupKey)) fix(id);
    }

    // What the day already had stays a candidate at the tier it was planned with, and outweighs
    // anything new, so it only moves when the change leaves it no room.
    const sticky = new Map(ctx.scores);
    for (const i of before) {
      const sc = sticky.get(i.sessionId);
      sticky.set(i.sessionId, { id: i.sessionId, score: sc?.score ?? i.score, reasons: sc?.reasons ?? i.reasons, tier: i.tier, value: (sc?.value ?? 0) + STICKY_VALUE });
    }
    const r = solveDay(new PlanContext(world, catalog, sticky, req), {
      date,
      origin: { place: req.hotelId, time: null },
      mandatorySessions: [...mandatory.values()],
      commitments: activeCommitments(req.commitments).filter((c) => commitmentDay(req, tz, c) === date),
      usedGroups,
    });
    for (const g of r.chosenGroups) usedGroups.add(g);
    conflicts.push(...r.conflicts);
    attachPlanB(ctx, r.day);
    results.set(date, r.day);
  }

  const days = req.days.map((d) => results.get(d) ?? prev.days.find((x) => x.date === d)).filter((d): d is DayPlan => !!d);
  const totals = days.reduce(
    (t, d) => ({ sessions: t.sessions + d.stats.sessions, walkKm: t.walkKm + d.stats.walkKm, steps: t.steps + d.stats.steps }),
    { sessions: 0, walkKm: 0, steps: 0 },
  );
  totals.walkKm = Math.round(totals.walkKm * 10) / 10;
  const untouched = prev.conflicts.filter((c) => {
    const d = conflictDay(c, prev.request, catalog, tz) ?? conflictDay(c, req, catalog, tz);
    return !d || !target.has(d);
  });
  return { generatedAt: Date.now(), request: req, days, conflicts: [...untouched, ...conflicts], anchorMoves: prev.anchorMoves, watchLater: prev.watchLater, totals };
}

/**
 * Plans `ctx.req`, starting from the plan the attendee already has. When the request differs
 * from `base` only in its fixed items, just the days those touch are re-planned; anything
 * else is a full re-plan.
 */
export function replanFrom(ctx: PlanContext, prev: WeekPlan | null, base: PlanRequest | null): WeekPlan {
  if (!prev || !base) return planWeek(ctx);
  const dates = fixedChangeDays(base, ctx.req, ctx.catalog, ctx.world.tz);
  return dates === null ? planWeek(ctx) : replanDays(ctx, prev, dates);
}

/**
 * Minutes after a party starts that still count as on time: re:Play runs four hours, and its
 * shuttles start only 15 minutes before the doors open. The plan uses it only when it has to:
 * with time to spare you arrive as the party starts.
 */
export const PARTY_GRACE_MIN = 30;

/**
 * Minutes to arrive early for a commitment: meetings need a margin, receptions don't. A party
 * is a negative buffer: arriving in its first {@link PARTY_GRACE_MIN} minutes is fine, so the
 * planner takes the party shuttle instead of a cab just to be there as the doors open.
 */
export function commitmentBuffer(c: Commitment): number {
  if (c.kind === 'party') return -PARTY_GRACE_MIN;
  return c.kind === 'event' ? 0 : 5;
}

function fitsDay(ctx: PlanContext, s: NormSession, sessions: NormSession[], commitments: Commitment[], strict: boolean): boolean {
  const nodes = [
    ...sessions.map((x) => sessionNode(ctx, x, true)),
    ...commitments.map<Node>((c) => ({ kind: 'commitment', key: c.id, start: c.start, end: c.end, place: c.placeId, placeId: c.placeId, value: 0, mandatory: true, counts: 0, buffer: commitmentBuffer(c), commitment: c })),
    sessionNode(ctx, s, true),
  ].sort((a, b) => a.start - b.start);
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1]!;
    const b = nodes[i]!;
    if (a.end > b.start || (strict && !feasible(ctx, a, b))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Plan B
// ---------------------------------------------------------------------------

/** For each planned session: backups that fit the same slot (same predecessor and successor). */
export function attachPlanB(ctx: PlanContext, day: DayPlan, max = 3): void {
  const located = day.items.filter((i) => i.kind === 'session' || i.kind === 'commitment' || i.kind === 'hotel' || (i.kind === 'program' && i.placeId));
  const planned = new Set(day.items.filter((i) => i.kind === 'session').map((i) => (i as SessionItem).sessionId));
  const plannedGroups = new Set([...planned].map((id) => ctx.catalog.byId.get(id)?.groupKey));

  for (let k = 0; k < located.length; k++) {
    const item = located[k]!;
    if (item.kind !== 'session') continue;
    const prev = located[k - 1];
    const next = located[k + 1];
    const prevPlace = prev && 'placeId' in prev && prev.placeId ? prev.placeId : ctx.req.hotelId;
    const prevEnd = prev ? prev.end : item.start - 60 * MIN;
    const nextPlace = next && 'placeId' in next && next.placeId ? next.placeId : ctx.req.hotelId;
    const nextStart = next && next.kind !== 'hotel' ? next.start - 5 * MIN : Number.MAX_SAFE_INTEGER;
    const self = ctx.catalog.byId.get(item.sessionId);
    const opts: PlanBOption[] = [];
    for (const c of ctx.catalog.sessions) {
      if (c.date !== day.date || c.allDay || !c.venueId || planned.has(c.id)) continue;
      if (c.groupKey !== self?.groupKey && plannedGroups.has(c.groupKey)) continue;
      if (ctx.req.banned.includes(c.id)) continue;
      const sc = ctx.scores.get(c.id);
      if (!sc || sc.tier === 'skip') continue;
      // Must overlap the planned slot to be a real alternative for it.
      if (c.end <= item.start || c.start >= item.end) continue;
      const inLeg = ctx.leg(prevPlace, c.venueId, prevEnd);
      if (prevEnd + inLeg.minutes * MIN > c.start) continue;
      const outLeg = ctx.leg(c.venueId, nextPlace, c.end);
      if (c.end + outLeg.minutes * MIN > nextStart) continue;
      const isRepeat = c.groupKey === self?.groupKey;
      const walkUp = c.seat === 'walkUp' || !c.reservable;
      const travel = Math.round(inLeg.minutes);
      const where = c.venueId === item.placeId ? 'same venue' : `${travel} min ${inLeg.mode === 'walk' ? 'walk' : `by ${inLeg.mode}`}`;
      opts.push({
        sessionId: c.id,
        reason: [isRepeat ? 'Repeat of this session' : sc.reasons[0], walkUp ? 'Walk-up' : c.seat === 'available' ? 'Seats available' : null, where]
          .filter(Boolean)
          .join(', '),
        travelMinutes: travel,
        value: sc.value + (isRepeat ? 5 : 0) + (walkUp || c.seat === 'available' ? 1.5 : 0) - ctx.req.travelWeight * (inLeg.minutes + outLeg.minutes),
        isRepeat,
      });
    }
    item.planB = opts.sort((a, b) => b.value - a.value).slice(0, max);
  }
}
