import type { NormSession } from './catalog';
import { activeCommitments } from './commitments';
import type { DayPlan, PlanItem, SessionItem, WeekPlan } from './plan-types';
import { PlanContext, attachPlanB, solveDay, statsFor } from './solver';
import { MIN, localDate, windowToEpochs, zonedToEpoch } from './time';
import { resolvePlace, type Leg, type PlaceRef } from './travel';

export type PlanDiff = { kept: string[]; dropped: string[]; added: string[] };

const sessionIds = (items: PlanItem[]) =>
  items.filter((i): i is SessionItem => i.kind === 'session').map((i) => i.sessionId);

/**
 * Re-solves the rest of one day from a (time, place) start. The same routine covers every
 * trigger: a new meeting, "I'm running late", "this session is full", and "what now?".
 * Reserved sessions, anchors and commitments stay locked.
 */
export function replanDay(
  ctx: PlanContext,
  week: WeekPlan,
  date: string,
  from: { time: number; place: PlaceRef },
  opts: { ban?: string[] } = {},
): { week: WeekPlan; day: DayPlan; diff: PlanDiff } {
  const prev = week.days.find((d) => d.date === date);
  const history = (prev?.items ?? []).filter((i) => i.end <= from.time && i.kind !== 'hotel');
  const req = { ...ctx.req, banned: [...ctx.req.banned, ...(opts.ban ?? [])] };
  const liveCtx = new PlanContext(ctx.world, ctx.catalog, ctx.scores, req);

  const usedGroups = new Set<string>();
  for (const d of week.days) {
    const items = d.date === date ? history : d.items;
    for (const id of sessionIds(items)) {
      const g = ctx.catalog.byId.get(id)?.groupKey;
      if (g) usedGroups.add(g);
    }
  }

  const sidelined = new Set(req.sidelined ?? []);
  const lockedIds = new Set(
    [...req.reserved, ...(prev?.items ?? []).filter((i): i is SessionItem => i.kind === 'session' && i.anchor).map((i) => i.sessionId)].filter(
      (id) => !sidelined.has(id),
    ),
  );
  const mandatorySessions = [...lockedIds]
    .map((id) => ctx.catalog.byId.get(id))
    .filter((s): s is NormSession => !!s && s.date === date && s.start >= from.time && !req.banned.includes(s.id));
  const commitments = activeCommitments(req.commitments).filter((c) => localDate(c.start, ctx.world.tz) === date && c.start >= from.time);

  const r = solveDay(liveCtx, {
    date,
    origin: { place: from.place, time: from.time },
    mandatorySessions,
    commitments,
    usedGroups,
    notBefore: from.time,
  });
  attachPlanB(liveCtx, r.day);

  const items = [...history, ...r.day.items].sort((a, b) => a.start - b.start);
  const day: DayPlan = { date, items, stats: statsFor(liveCtx, items), warnings: r.day.warnings };
  const before = new Set(sessionIds((prev?.items ?? []).filter((i) => i.start >= from.time)));
  const after = new Set(sessionIds(r.day.items));
  const diff: PlanDiff = {
    kept: [...after].filter((id) => before.has(id)),
    dropped: [...before].filter((id) => !after.has(id)),
    added: [...after].filter((id) => !before.has(id)),
  };
  const days = week.days.map((d) => (d.date === date ? day : d));
  return { week: { ...week, generatedAt: Date.now(), days, conflicts: [...week.conflicts, ...r.conflicts] }, day, diff };
}

export type NowOption = {
  kind: 'session' | 'plan' | 'expo' | 'lunch' | 'rest';
  title: string;
  sessionId?: string;
  start: number;
  end: number;
  placeId: string | null;
  leg: Leg | null;
  reason: string;
  score: number;
};

/**
 * "It's 2:10, I'm at MGM Grand, I have 90 minutes before a meeting at Wynn. What's worth it?"
 * Ranks what you can reach and still make your next fixed item.
 */
export function whatNow(ctx: PlanContext, week: WeekPlan, now: number, here: PlaceRef, limit = 5): NowOption[] {
  const { world, catalog } = ctx;
  const date = localDate(now, world.tz);
  const day = week.days.find((d) => d.date === date);
  const upcoming = (day?.items ?? []).filter((i) => i.start > now);
  const nextFixed = upcoming.find(
    (i) => i.kind === 'commitment' || (i.kind === 'session' && (i.anchor || i.reserved)) || (i.kind === 'program' && !i.virtual),
  );
  const deadline = nextFixed?.start ?? Number.MAX_SAFE_INTEGER;
  const deadlinePlace = nextFixed && 'placeId' in nextFixed && nextFixed.placeId ? nextFixed.placeId : ctx.req.hotelId;
  const herePlace = resolvePlace(world, here);

  const usedGroups = new Set(
    week.days.flatMap((d) => sessionIds(d.items.filter((i) => d.date !== date || i.end <= now))).map((id) => catalog.byId.get(id)?.groupKey),
  );
  const options: NowOption[] = [];

  for (const s of catalog.sessions) {
    if (s.date !== date || s.allDay || !s.venueId || s.start < now || s.start > now + 3 * 60 * MIN) continue;
    if (usedGroups.has(s.groupKey) || ctx.req.banned.includes(s.id)) continue;
    const sc = ctx.scores.get(s.id);
    if (!sc || sc.tier === 'skip') continue;
    const arriveBy = s.start - ctx.queueBuffer(s) * MIN;
    const leg = ctx.leg(here, s.venueId, now, arriveBy);
    if (now + leg.minutes * MIN > arriveBy) continue;
    const out = ctx.leg(s.venueId, deadlinePlace, s.end);
    if (s.end + out.minutes * MIN > deadline) continue;
    const inPlan = upcoming.some((i) => i.kind === 'session' && i.sessionId === s.id);
    const wait = (s.start - now) / MIN;
    options.push({
      kind: inPlan ? 'plan' : 'session',
      title: s.title,
      sessionId: s.id,
      start: s.start,
      end: s.end,
      placeId: s.venueId,
      leg,
      reason: inPlan ? 'Already in your plan' : [sc.reasons[0], s.seat === 'walkUp' ? 'walk-up' : null].filter(Boolean).join(', '),
      score: sc.value + (inPlan ? 3 : 0) - ctx.req.travelWeight * leg.minutes - wait * 0.01,
    });
  }

  // Expo, if it's open and you have time.
  const expo = world.logistics.program.find((b) => b.kind === 'expo' && b.date === date);
  if (expo) {
    const [es, ee] = windowToEpochs(expo, world.tz);
    const place = expo.locations[0] ?? 'venetian';
    const leg = ctx.leg(here, place, now);
    const arrive = now + leg.minutes * MIN;
    const leaveBy = deadline - ctx.leg(place, deadlinePlace, arrive).minutes * MIN;
    if (arrive < ee && arrive >= es - 15 * MIN && leaveBy - arrive >= 40 * MIN) {
      options.push({
        kind: 'expo',
        title: 'Walk the Expo',
        start: Math.max(arrive, es),
        end: Math.min(ee, leaveBy),
        placeId: place,
        leg,
        reason: `${Math.round((Math.min(ee, leaveBy) - arrive) / MIN)} min free`,
        score: 2.5,
      });
    }
  }

  // Lunch, if it's lunchtime and the venue you're at serves it.
  const lunch = world.logistics.meals.find((m) => m.meal === 'lunch' && m.date === date);
  if (lunch) {
    const [ls, le] = windowToEpochs(lunch, world.tz);
    if (now >= ls - 15 * MIN && now < le && lunch.venues.includes(herePlace.id)) {
      options.push({ kind: 'lunch', title: `Lunch at ${herePlace.name}`, start: now, end: Math.min(le, now + 40 * MIN), placeId: herePlace.id, leg: null, reason: 'Served here now (prior-year info)', score: 4 });
    }
  }

  options.sort((a, b) => b.score - a.score);
  const top = options.slice(0, limit);
  if (top.length === 0) {
    top.push({ kind: 'rest', title: 'Recharge', start: now, end: deadline === Number.MAX_SAFE_INTEGER ? now + 30 * MIN : deadline, placeId: herePlace.id, leg: null, reason: 'Nothing worthwhile fits before your next item', score: 0 });
  }
  return top;
}

export type SlotOption = {
  start: number;
  end: number;
  placeId: string;
  /** Plan sessions you'd give up. */
  displaced: string[];
  cost: number;
  explanation: string;
};

/** "30 min with a customer Tuesday afternoon": ranks windows by what they'd displace plus travel. */
export function findMeetingSlot(
  ctx: PlanContext,
  week: WeekPlan,
  q: { date: string; durationMin: number; from: number; to: number; placeId?: string },
  limit = 5,
): SlotOption[] {
  const day = week.days.find((d) => d.date === q.date);
  const items = day?.items ?? [];
  const out: SlotOption[] = [];
  for (let t = q.from; t + q.durationMin * MIN <= q.to; t += 15 * MIN) {
    const end = t + q.durationMin * MIN;
    const before = [...items].reverse().find((i) => i.end <= t && 'placeId' in i && i.placeId) as { placeId: string; end: number } | undefined;
    const after = items.find((i) => i.start >= end && 'placeId' in i && i.placeId) as { placeId: string; start: number } | undefined;
    const place = q.placeId ?? before?.placeId ?? ctx.req.hotelId;
    const inLeg = before ? ctx.leg(before.placeId, place, before.end) : null;
    const outLeg = after ? ctx.leg(place, after.placeId, end) : null;
    const busyFrom = t - (inLeg?.minutes ?? 0) * MIN;
    const busyTo = end + (outLeg?.minutes ?? 0) * MIN;
    const clash = items.filter((i) => i.kind !== 'travel' && i.kind !== 'hotel' && i.kind !== 'meal' && i.start < busyTo && i.end > busyFrom);
    if (clash.some((i) => i.kind === 'commitment' || (i.kind === 'session' && (i.reserved || i.anchor)) || (i.kind === 'program' && !i.virtual))) continue;
    const displaced = clash.filter((i): i is SessionItem => i.kind === 'session').map((i) => i.sessionId);
    const cost = displaced.reduce((c, id) => c + ctx.value(id), 0) + ctx.req.travelWeight * ((inLeg?.minutes ?? 0) + (outLeg?.minutes ?? 0));
    const placeName = ctx.world.places.get(place)?.name ?? place;
    out.push({
      start: t,
      end,
      placeId: place,
      displaced,
      cost,
      explanation: displaced.length
        ? `Gives up ${displaced.length} session${displaced.length > 1 ? 's' : ''}; meet at ${placeName}`
        : `Free in your plan; meet at ${placeName}`,
    });
  }
  return out.sort((a, b) => a.cost - b.cost || a.start - b.start).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Plan files (team coverage and meet-ups). They carry only ids, times and places,
// never catalog text: each app resolves details from its own attendee's catalog.
// ---------------------------------------------------------------------------

export type PlanFile = {
  format: 'auto-invent-plan@1';
  name: string;
  eventId: string;
  exportedAt: string;
  days: Array<{ date: string; items: Array<{ kind: 'session' | 'busy'; sessionId?: string; start: number; end: number; placeId: string | null }> }>;
};

export function exportPlanFile(week: WeekPlan, name: string, eventId: string): PlanFile {
  return {
    format: 'auto-invent-plan@1',
    name,
    eventId,
    exportedAt: new Date().toISOString(),
    days: week.days.map((d) => ({
      date: d.date,
      items: d.items
        .filter((i) => i.kind === 'session' || i.kind === 'commitment' || (i.kind === 'program' && !i.virtual))
        .map((i) => ({
          kind: i.kind === 'session' ? ('session' as const) : ('busy' as const),
          ...(i.kind === 'session' ? { sessionId: i.sessionId } : {}),
          start: i.start,
          end: i.end,
          placeId: 'placeId' in i ? (i.placeId as string | null) : null,
        })),
    })),
  };
}

export type MeetupWindow = { date: string; start: number; end: number; placeId: string; minutesA: number; minutesB: number };

/** Windows where both people are free and near each other, with where to meet. */
export function findMeetups(ctx: PlanContext, a: PlanFile, b: PlanFile, minMinutes = 30, limit = 8): MeetupWindow[] {
  const out: MeetupWindow[] = [];
  const venues = ctx.world.properties.filter((p) => p.role !== 'hotel').map((p) => p.id);
  for (const da of a.days) {
    const db = b.days.find((d) => d.date === da.date);
    if (!db) continue;
    const dayStart = zonedToEpoch(da.date, '08:00', ctx.world.tz);
    const dayEnd = zonedToEpoch(da.date, '18:00', ctx.world.tz);
    const gapsA = gaps(da.items, dayStart, dayEnd);
    const gapsB = gaps(db.items, dayStart, dayEnd);
    for (const ga of gapsA)
      for (const gb of gapsB) {
        const s = Math.max(ga.start, gb.start);
        const e = Math.min(ga.end, gb.end);
        if (e - s < minMinutes * MIN) continue;
        let best: { place: string; worst: number; ma: number; mb: number } | null = null;
        for (const v of venues) {
          const ma = ga.placeId ? ctx.leg(ga.placeId, v, s).minutes : 0;
          const mb = gb.placeId ? ctx.leg(gb.placeId, v, s).minutes : 0;
          const worst = Math.max(ma, mb);
          if (!best || worst < best.worst) best = { place: v, worst, ma, mb };
        }
        if (!best) continue;
        const start = s + best.worst * MIN;
        if (e - start < minMinutes * MIN) continue;
        out.push({ date: da.date, start, end: e, placeId: best.place, minutesA: Math.round(best.ma), minutesB: Math.round(best.mb) });
      }
  }
  return out.sort((x, y) => y.end - y.start - (x.end - x.start)).slice(0, limit);
}

function gaps(items: PlanFile['days'][number]['items'], from: number, to: number) {
  const sorted = [...items].sort((x, y) => x.start - y.start);
  const out: Array<{ start: number; end: number; placeId: string | null }> = [];
  let cursor = from;
  let place: string | null = null;
  for (const i of sorted) {
    if (i.start > cursor) out.push({ start: cursor, end: Math.min(i.start, to), placeId: place });
    cursor = Math.max(cursor, i.end);
    place = i.placeId ?? place;
  }
  if (cursor < to) out.push({ start: cursor, end: to, placeId: place });
  return out.filter((g) => g.end > g.start);
}

export type CoverageReport = {
  covered: Array<{ groupKey: string; sessionId: string; members: string[] }>;
  duplicates: Array<{ sessionId: string; members: string[]; suggestion?: { member: string; swapTo: string; reason: string } }>;
};

/** Team coverage: find sessions several colleagues are all attending, and suggest swaps. */
export function teamCoverage(ctx: PlanContext, files: PlanFile[]): CoverageReport {
  const byGroup = new Map<string, { sessionId: string; members: Set<string> }>();
  for (const f of files)
    for (const d of f.days)
      for (const i of d.items) {
        if (!i.sessionId) continue;
        const s = ctx.catalog.byId.get(i.sessionId);
        if (!s) continue;
        const g = byGroup.get(s.groupKey) ?? { sessionId: s.id, members: new Set<string>() };
        g.members.add(f.name);
        byGroup.set(s.groupKey, g);
      }
  const coveredGroups = new Set(byGroup.keys());
  const covered = [...byGroup.entries()].map(([groupKey, g]) => ({ groupKey, sessionId: g.sessionId, members: [...g.members] }));
  const duplicates = covered
    .filter((c) => c.members.length > 1)
    .map((c) => {
      const s = ctx.catalog.byId.get(c.sessionId)!;
      const member = c.members[c.members.length - 1]!;
      const alt = ctx.catalog.sessions
        .filter((x) => x.date === s.date && !x.allDay && x.venueId && !coveredGroups.has(x.groupKey) && x.start < s.end && x.end > s.start)
        .map((x) => ({ x, v: ctx.value(x.id) - (x.venueId === s.venueId ? 0 : 1.5) }))
        .sort((p, q) => q.v - p.v)[0];
      return {
        sessionId: c.sessionId,
        members: c.members,
        ...(alt && alt.v > 0
          ? { suggestion: { member, swapTo: alt.x.id, reason: alt.x.venueId === s.venueId ? 'Same time, same venue, not covered yet' : 'Same time, not covered yet' } }
          : {}),
      };
    });
  return { covered, duplicates };
}

/** A plan change awaiting the attendee's approval (the UI shows the diff before applying). */
export type Proposal = {
  title: string;
  detail?: string;
  week: WeekPlan;
  diff: PlanDiff;
  request?: import('./plan-types').PlanRequest;
  profile?: import('./profile').Profile;
};

/** Which sessions a change adds, drops and keeps, across the whole week. */
export function diffWeeks(a: WeekPlan | null, b: WeekPlan): PlanDiff {
  const ids = (w: WeekPlan | null) => (w ? w.days.flatMap((d) => sessionIds(d.items)) : []);
  const before = new Set(ids(a));
  const after = new Set(ids(b));
  return {
    kept: [...after].filter((x) => before.has(x)),
    dropped: [...before].filter((x) => !after.has(x)),
    added: [...after].filter((x) => !before.has(x)),
  };
}
