import { venueFromRoom, whereOf, type Catalog, type CommitmentItem, type DayPlan, type MealItem, type PlanItem, type PlanRequest, type ProgramItem, type SessionItem, type TravelItem, type World } from '@auto-invent/core';
import { MODE_LABEL, minutes, placeName } from './format';

/** Somewhere to be. */
export type Stop = SessionItem | CommitmentItem | ProgramItem;
/** Anything that takes up time: a stop, a meal, or a trip. */
export type Activity = Stop | MealItem | TravelItem;

/**
 * Where the day stands at one moment, worked out once so every view lights the same thing.
 * `in`: at something. `travel`: on a trip. `gap`: between things. `before`: nothing has started
 * yet. `after`: the day is done. `off`: no plan for this day.
 */
export type Current = {
  phase: 'in' | 'travel' | 'gap' | 'before' | 'after' | 'off';
  /** The thing you're at, or the trip you're on. */
  item: Activity | null;
  /** How far through `item`, 0 to 1. */
  progress: number;
  /** The next place to be. */
  nextStop: Stop | null;
  /** The trip to it. It may already be under way. */
  leg: TravelItem | null;
  /** The next thing of any kind, for a day with a meal or a trip home still to come. */
  upcoming: Activity | null;
};

const OFF: Current = { phase: 'off', item: null, progress: 0, nextStop: null, leg: null, upcoming: null };

const isStop = (i: PlanItem): i is Stop => i.kind === 'session' || i.kind === 'commitment' || i.kind === 'program';
const isActivity = (i: PlanItem): i is Activity => i.kind !== 'hotel' && !(i.kind === 'meal' && i.boxed);

export function currentOf(day: DayPlan | undefined, now: number): Current {
  if (!day) return OFF;
  const items = day.items;
  const on = items.filter((i): i is Activity => isActivity(i) && i.start <= now && i.end > now);

  // A session or an event you are at outranks a keynote stream or the lunch window around it.
  const at = [...on].reverse().find((i): i is SessionItem | CommitmentItem => i.kind === 'session' || i.kind === 'commitment');
  const trip = on.find((i): i is TravelItem => i.kind === 'travel');
  const meal = on.find((i): i is MealItem => i.kind === 'meal');
  const program = on.find((i): i is ProgramItem => i.kind === 'program' && !i.virtual) ?? on.find((i): i is ProgramItem => i.kind === 'program');
  // A party's trip can leave after the party starts: until you arrive, you are on the way.
  const onTheWay = trip && (!at || trip.leg.to === at.placeId) ? trip : undefined;
  const item: Activity | null = onTheWay ?? at ?? trip ?? meal ?? program ?? null;

  const nextStop = items.find((i): i is Stop => isStop(i) && !(i.kind === 'program' && i.virtual) && i.start > now) ?? null;
  const leg =
    items.find(
      (i): i is TravelItem =>
        i.kind === 'travel' && i.end > now && (!nextStop || i.start <= nextStop.start || (!!nextStop.placeId && i.leg.to === nextStop.placeId && i.start < nextStop.end)),
    ) ?? null;
  const upcoming = items.find((i): i is Activity => isActivity(i) && i.start > now) ?? null;

  if (item) {
    const progress = Math.min(1, Math.max(0, (now - item.start) / Math.max(1, item.end - item.start)));
    return { phase: item.kind === 'travel' ? 'travel' : 'in', item, progress, nextStop, leg, upcoming };
  }
  if (!upcoming && !nextStop && !leg) return { ...OFF, phase: 'after' };
  const started = items.some((i) => i.start <= now);
  return { phase: started ? 'gap' : 'before', item: null, progress: 0, nextStop, leg, upcoming };
}

export type ItemState = 'past' | 'now' | 'next' | 'leave' | 'later';

/** How one row of the day stands: done, the current thing, the next stop, the trip to leave for, or later. */
export function stateOf(i: PlanItem, c: Current, now: number): ItemState {
  if (c.phase === 'off') return 'later';
  if (c.item && i.id === c.item.id) return 'now';
  if (i.end <= now) return 'past';
  if (c.leg && i.id === c.leg.id && i.start > now) return 'leave';
  if (c.nextStop && i.id === c.nextStop.id) return 'next';
  return 'later';
}

/** Where the "now" marker goes when you are between things: in front of this item. Null when it sits on an item, or the day is over. */
export function gapBefore(ordered: PlanItem[], c: Current, now: number): PlanItem | null {
  if (c.phase !== 'gap' && c.phase !== 'before') return null;
  return ordered.find((i) => i.start > now) ?? null;
}

/** The place the plan has you at, or between (for a trip): used to put the marker on the day line and the map. */
export function placeNow(day: DayPlan | undefined, c: Current, now: number): { at: string } | { from: string; to: string; progress: number } | null {
  if (!day || c.phase === 'off') return null;
  if (c.item?.kind === 'travel') return { from: c.item.leg.from, to: c.item.leg.to, progress: c.progress };
  if (c.item?.placeId) return { at: c.item.placeId };
  const last = [...day.items].reverse().find((i) => i.start <= now && (i.kind === 'travel' || ('placeId' in i && !!i.placeId)));
  if (!last) {
    const home = day.items.find((i) => i.kind === 'hotel');
    return home ? { at: home.placeId } : null;
  }
  return { at: last.kind === 'travel' ? last.leg.to : (last as { placeId: string }).placeId };
}

export function titleOf(i: Activity, catalog: Catalog | null, world: World): string {
  switch (i.kind) {
    case 'session':
      return catalog?.byId.get(i.sessionId)?.title ?? i.sessionId;
    case 'commitment':
    case 'program':
      return i.title;
    case 'meal':
      return i.meal === 'lunch' ? 'Lunch' : 'Breakfast';
    case 'travel':
      return `${MODE_LABEL[i.leg.mode]} to ${placeName(world, i.leg.to)}`;
  }
}

/** "Room 4201, The Venetian": the spot first, then the property. Empty for a trip. */
export function whereIs(i: Activity, catalog: Catalog | null, world: World, request: PlanRequest | null): string {
  switch (i.kind) {
    case 'session': {
      // Catalog rooms read "Property | Level 2 | Room 210": the property is said once, at the end.
      const raw = catalog?.byId.get(i.sessionId)?.room ?? '';
      const parts = raw.split('|').map((x) => x.trim()).filter(Boolean);
      if (parts.length > 1 && venueFromRoom(raw) === parts[0]) parts.shift();
      const room = parts.join(', ');
      return whereOf(room ? { room } : {}, placeName(world, i.placeId));
    }
    case 'commitment':
      return whereOf(request?.commitments.find((c) => c.id === i.commitmentId) ?? {}, placeName(world, i.placeId));
    case 'program':
      return i.placeId && !i.virtual ? placeName(world, i.placeId) : '';
    case 'meal':
      return placeName(world, i.placeId);
    case 'travel':
      return '';
  }
}

/** "23 min left". */
export function timeLeft(end: number, now: number): string {
  const m = Math.ceil((end - now) / 60_000);
  return m <= 0 ? 'ending now' : `${minutes(m)} left`;
}
