import { seatHold, type PlanItem, type Schedule, type SessionItem, type World } from '@auto-invent/core';

/**
 * A reserved seat is not kept until the start: an empty one goes to the walk-up line a few
 * minutes before. This is what every view shows for a session you hold a seat for.
 */
export type Hold = {
  /** Be seated by this time. The plan's own arrive-by when that is earlier. */
  by: number;
  /** An empty reserved seat goes to the walk-up line now. */
  releasedAt: number;
  /** `ahead`: time in hand. `go`: be seated now. `released`: empty seats have gone. `started`: the session is on. */
  state: 'ahead' | 'go' | 'released' | 'started';
};

/** Reserved in the plan, or on the official schedule read since. */
export function isHeld(i: PlanItem | null | undefined, schedule: Pick<Schedule, 'reserved'> | null | undefined): i is SessionItem {
  return !!i && i.kind === 'session' && (i.reserved || !!schedule?.reserved.includes(i.sessionId));
}

export function holdOf(i: Pick<SessionItem, 'start' | 'arriveBy'>, world: World, now: number): Hold {
  const h = seatHold(world, i.start);
  // A plan made before this rule may aim to arrive later than the seat allows: the seat wins.
  const by = Math.min(i.arriveBy, h.arriveBy);
  const state = now >= i.start ? 'started' : now >= h.releasedAt ? 'released' : now >= by ? 'go' : 'ahead';
  return { by, releasedAt: h.releasedAt, state };
}

/** Minutes earlier a planned trip has to leave to have you seated in time. 0 when it already does. */
export function leaveEarlier(tripEnd: number, hold: Pick<Hold, 'by'>): number {
  return Math.max(0, Math.ceil((tripEnd - hold.by) / 60_000));
}

/**
 * The reserved session a trip is taking you to, if any: the first stop after it, when you hold a
 * seat there. A trip to a meal or an event has no seat to lose.
 */
export function heldAfter(items: PlanItem[], tripIndex: number, schedule: Pick<Schedule, 'reserved'> | null | undefined): SessionItem | null {
  const trip = items[tripIndex];
  if (!trip || trip.kind !== 'travel') return null;
  const next = items.slice(tripIndex + 1).find((i) => i.kind === 'session' || i.kind === 'commitment');
  return isHeld(next, schedule) && next.placeId === trip.leg.to && next.start >= trip.end ? next : null;
}
