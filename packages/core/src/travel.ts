import type { LngLat } from './data-types';
import { haversineKm } from './geo';
import { MIN, epochToLocal, formatTime, zonedToEpoch, addDays } from './time';
import { pairKey, type Place, type Stop, type World } from './world';

export type Mode = 'stay' | 'walk' | 'shuttle' | 'monorail' | 'cab' | 'accessible';

export type Mobility = 'none' | 'reduced' | 'wheelchair';

export type TravelPrefs = {
  /** Longest walk (minutes) the attendee is happy to do for one leg. */
  maxWalkMin: number;
  mobility: Mobility;
  /** Minutes to get between rooms inside one property (these casinos are huge). */
  sameVenueMin: number;
  /** Modes you usually take (e.g. the monorail): chosen when on time and not much slower. */
  preferModes?: Mode[];
};

/** How much slower (minutes) a preferred mode may be than the default pick and still win. */
const PREFER_SLACK_MIN = 15;

export const defaultTravelPrefs = (): TravelPrefs => ({ maxWalkMin: 20, mobility: 'none', sameVenueMin: 8 });

export type ModeOption = {
  mode: Mode;
  minutes: number;
  walkKm: number;
  estimate: boolean;
  indoor: boolean;
  /** Human instructions, e.g. ["Walk to Harrah's/The LINQ station (6 min)", "Monorail 2 stops to MGM Grand"]. */
  steps: string[];
  /** Stops ridden, for rail legs. */
  stops?: number;
  /** The stations used (boarding, alighting), for monorail legs. */
  via?: [string, string];
};

export type Leg = ModeOption & {
  from: string;
  to: string;
  /** Why this mode was chosen, always set when the mode is cab/accessible. */
  reason: string;
  alternatives: Array<Pick<ModeOption, 'mode' | 'minutes'>>;
  late: boolean;
};

/** A place id, or an ad-hoc point (live mode "I'm here"). */
export type PlaceRef = string | { id: string; name: string; point: LngLat };

export function resolvePlace(world: World, ref: PlaceRef): Place {
  if (typeof ref !== 'string') return { ...ref, kind: 'point', shuttleStop: false };
  const p = world.places.get(ref);
  if (!p) throw new Error(`Unknown place: ${ref}`);
  return p;
}

const SHUTTLE_KMH = 22;
const CAB_KMH = 20;
const DRIVE_DETOUR = 1.35;
const MONORAIL_ACCESS_MIN = 4; // stations sit at the back of the casinos, up escalators
const STATION_MAX_KM = 0.9;
/** A station the campus data names for a property is worth a longer walk (Caesars Palace is ~0.9 km from its own). */
const NAMED_STATION_MAX_KM = 1.4;

/** Walking distance between two points: the routed path when we have one, else straight line plus a detour allowance. */
function walkKm(world: World, aId: string, a: LngLat, bId: string, b: LngLat): number {
  return world.walkPaths.get(pairKey(aId, bId))?.km ?? haversineKm(a, b) * world.logistics.walking.detourFactor;
}

function walkMinutesFor(world: World, km: number): number {
  return (km * 60) / world.logistics.walking.speedKmh;
}

function walkOption(world: World, a: Place, b: Place, prefs: TravelPrefs): ModeOption {
  if (a.id === b.id) {
    return { mode: 'stay', minutes: prefs.sameVenueMin, walkKm: 0.3, estimate: true, indoor: true, steps: [`Within ${a.name}`] };
  }
  const indoor = world.indoor.get(pairKey(a.id, b.id));
  const km = walkKm(world, a.id, a.point, b.id, b.point);
  if (indoor) {
    // OpenStreetMap doesn't map casino interiors, so street routes between connected resorts
    // overstate the walk: indoor connectors keep their measured time.
    return {
      mode: 'walk',
      minutes: indoor.minutes,
      walkKm: (indoor.minutes / 60) * world.logistics.walking.speedKmh,
      estimate: true,
      indoor: true,
      steps: [`Walk to ${b.name}: ${indoor.note}`],
    };
  }
  return { mode: 'walk', minutes: walkMinutesFor(world, km), walkKm: km, estimate: true, indoor: false, steps: [`Walk to ${b.name}`] };
}

function within(windows: World['shuttleWindows'], t: number): boolean {
  return windows.some(([s, e]) => t >= s && t < e);
}

function shuttleOption(world: World, a: Place, b: Place, t: number): ModeOption | null {
  if (a.id === b.id || !a.shuttleStop || !b.shuttleStop) return null;
  if (world.walkable.has(pairKey(a.id, b.id))) return null;
  const replay = a.id === 'replay-grounds' || b.id === 'replay-grounds';
  // Some days run a limited service (Sunday, Friday): both ends must be on that day's stop list.
  const service = (replay ? world.replayWindows : world.shuttleWindows).find(([s, e]) => t >= s && t < e);
  if (!service || (service[2] && !(service[2].has(a.id) && service[2].has(b.id)))) return null;
  const s = world.logistics.shuttle;
  const drive = (haversineKm(a.point, b.point) * DRIVE_DETOUR * 60) / SHUTTLE_KMH;
  return {
    mode: 'shuttle',
    minutes: s.boardingMin * 2 + s.headwayMin / 2 + drive,
    walkKm: 0.4,
    estimate: true,
    indoor: false,
    steps: [`re:Invent shuttle from ${a.name} to ${b.name}`],
  };
}

function nearestStop(stops: Stop[], p: Place, maxKm: number, preferredId?: string): { stop: Stop; km: number } | null {
  if (preferredId) {
    const s = stops.find((x) => x.id === preferredId);
    if (s) return { stop: s, km: haversineKm(p.point, s.point) };
  }
  let best: { stop: Stop; km: number } | null = null;
  for (const s of stops) {
    const km = haversineKm(p.point, s.point);
    if (km <= maxKm && (!best || km < best.km)) best = { stop: s, km };
  }
  return best;
}

/** Is the monorail running at instant t? Handles closings after midnight. */
export function monorailRunning(world: World, t: number): boolean {
  const hours = world.logistics.monorail.hours;
  const { date, weekday } = epochToLocal(t, world.tz);
  const check = (d: string, wd: number) => {
    const h = hours[String(wd)];
    if (!h) return false;
    const open = zonedToEpoch(d, h.open, world.tz);
    const close = h.closeNextDay ? zonedToEpoch(addDays(d, 1), h.close, world.tz) : zonedToEpoch(d, h.close, world.tz);
    return t >= open && t < close;
  };
  return check(date, weekday) || check(addDays(date, -1), (weekday + 6) % 7);
}

function monorailOption(world: World, a: Place, b: Place, t: number): ModeOption | null {
  if (a.id === b.id || world.monorailStations.length === 0) return null;
  const sa = nearestStop(world.monorailStations, a, STATION_MAX_KM, a.nearestMonorailStationId);
  const sb = nearestStop(world.monorailStations, b, STATION_MAX_KM, b.nearestMonorailStationId);
  if (!sa || !sb || sa.stop.id === sb.stop.id) return null;
  const cap = (p: Place) => (p.nearestMonorailStationId ? NAMED_STATION_MAX_KM : STATION_MAX_KM);
  if (sa.km > cap(a) || sb.km > cap(b)) return null;
  if (!monorailRunning(world, t)) return null;
  const m = world.logistics.monorail;
  const hops = Math.abs((sa.stop.sequence ?? 0) - (sb.stop.sequence ?? 0));
  const kmA = walkKm(world, a.id, a.point, sa.stop.id, sa.stop.point);
  const kmB = walkKm(world, sb.stop.id, sb.stop.point, b.id, b.point);
  const walkA = walkMinutesFor(world, kmA);
  const walkB = walkMinutesFor(world, kmB);
  const minutes = walkA + MONORAIL_ACCESS_MIN + m.headwayMin / 2 + hops * m.minutesPerHop + MONORAIL_ACCESS_MIN / 2 + walkB;
  return {
    mode: 'monorail',
    minutes,
    walkKm: kmA + kmB,
    estimate: true,
    indoor: false,
    stops: hops,
    via: [sa.stop.id, sb.stop.id],
    steps: [
      `Walk to ${sa.stop.name} station (${Math.round(walkA)} min)`,
      `Monorail ${hops} stop${hops === 1 ? '' : 's'} to ${sb.stop.name}${m.freeWithBadge ? ' (free with your badge)' : ''}`,
      `Walk to ${b.name} (${Math.round(walkB)} min)`,
    ],
  };
}

function cabOption(a: Place, b: Place, accessible = false): ModeOption {
  const km = haversineKm(a.point, b.point) * DRIVE_DETOUR;
  const wait = accessible ? 15 : 8; // rideshare zones are a walk from the casino floor
  return {
    mode: accessible ? 'accessible' : 'cab',
    minutes: wait + (km * 60) / CAB_KMH + 3,
    walkKm: 0.3,
    estimate: true,
    indoor: false,
    steps: accessible
      ? [`re:Invent accessible transportation from ${a.name} to ${b.name} (request at least 1 hour ahead)`]
      : [`Cab or rideshare from ${a.name} to ${b.name}`],
  };
}

const isAirport = (p: Place) => p.category === 'airport';

/**
 * Picks how to get from `from` to `to`, departing at `departAt`. Walk, then shuttle,
 * then monorail. A cab is suggested only when truly necessary, and the leg always says why.
 */
export function planLeg(
  world: World,
  fromRef: PlaceRef,
  toRef: PlaceRef,
  departAt: number,
  prefs: TravelPrefs,
  arriveBy?: number,
): Leg {
  const a = resolvePlace(world, fromRef);
  const b = resolvePlace(world, toRef);
  const walk = walkOption(world, a, b, prefs);
  const base = { from: a.id, to: b.id };

  if (walk.mode === 'stay') return { ...walk, ...base, reason: 'Same venue', alternatives: [], late: false };

  if (isAirport(a) || isAirport(b)) {
    const cab = cabOption(a, b);
    return { ...cab, ...base, reason: 'Airport transfer: a cab or rideshare is the normal choice', alternatives: [], late: false };
  }

  const maxWalk =
    prefs.mobility === 'wheelchair' ? Math.min(prefs.maxWalkMin, 10) : prefs.mobility === 'reduced' ? prefs.maxWalkMin * 0.6 : prefs.maxWalkMin;

  const transit = [shuttleOption(world, a, b, departAt), monorailOption(world, a, b, departAt)].filter(
    (o): o is ModeOption => o !== null,
  );
  const walkOk = walk.minutes <= maxWalk || (walk.indoor && prefs.mobility === 'none');
  const ordered = [...(walkOk ? [walk] : []), ...transit];
  const onTime = (o: ModeOption) => arriveBy === undefined || departAt + o.minutes * MIN <= arriveBy;
  const alternatives = [walk, ...transit].map((o) => ({ mode: o.mode, minutes: Math.round(o.minutes) }));

  // Your habit wins over the default order (not over a comfortable walk) when it's on time, not
  // much slower, and a real ride (a one-stop monorail hop with long walks either end isn't).
  const habit = prefs.preferModes?.length
    ? transit
        .filter((o) => prefs.preferModes!.includes(o.mode) && onTime(o) && (o.mode !== 'monorail' || (o.stops ?? 0) >= 2))
        .sort((x, y) => prefs.preferModes!.indexOf(x.mode) - prefs.preferModes!.indexOf(y.mode))[0]
    : undefined;

  // A walk a little over your tolerance beats slower transit, and beats a cab, but not your usual ride.
  const habitOverWalk = !!habit && habit.minutes <= walk.minutes + PREFER_SLACK_MIN;
  const walkStretch = !walkOk && prefs.mobility !== 'wheelchair' && walk.minutes <= maxWalk * 1.6 && onTime(walk) && !habitOverWalk;
  const fastestTransit = transit.filter(onTime).sort((x, y) => x.minutes - y.minutes)[0];
  if (walkStretch && (!fastestTransit || fastestTransit.minutes >= walk.minutes)) {
    return {
      ...walk,
      ...base,
      reason: fastestTransit ? 'Walking is quicker than transit here' : 'A longer walk than you prefer; no shuttle or transit connects these',
      alternatives: alternatives.filter((x) => x.mode !== 'walk'),
      late: false,
    };
  }

  const pick = ordered.find(onTime);
  if (habit && pick && pick.mode !== 'walk' && pick.mode !== habit.mode && habit.minutes <= pick.minutes + PREFER_SLACK_MIN) {
    return { ...habit, ...base, reason: `Your usual: ${reasonFor(habit, walkOk).toLowerCase()}`, alternatives: alternatives.filter((x) => x.mode !== habit.mode), late: false };
  }
  if (pick) {
    return { ...pick, ...base, reason: reasonFor(pick, walkOk), alternatives: alternatives.filter((x) => x.mode !== pick.mode), late: false };
  }

  // Nothing ordinary works. Decide whether a cab is truly necessary.
  if (prefs.mobility === 'wheelchair' && isConferenceHours(world, departAt)) {
    const acc = cabOption(a, b, true);
    return { ...acc, ...base, reason: 'Accessibility setting: walking distance is too far', alternatives, late: !onTime(acc) };
  }
  const cab = cabOption(a, b);
  const fastestOrdinary = [...ordered, walk].sort((x, y) => x.minutes - y.minutes)[0]!;
  if (ordered.length === 0) {
    const why = !monorailRunning(world, departAt)
      ? `Monorail closed at ${closingLabel(world, departAt)}, no shuttle at this hour, and it's a ${Math.round(walk.minutes)}-min walk`
      : `No shuttle or transit connects these, and it's a ${Math.round(walk.minutes)}-min walk`;
    return { ...cab, ...base, reason: why, alternatives, late: !onTime(cab) };
  }
  if (onTime(cab)) {
    return {
      ...cab,
      ...base,
      reason: `Only a cab arrives in time (${mode(fastestOrdinary.mode)} takes ${Math.round(fastestOrdinary.minutes)} min)`,
      alternatives,
      late: false,
    };
  }
  // Even a cab is late: recommend the fastest ordinary option and flag it.
  return { ...fastestOrdinary, ...base, reason: 'Tight connection: you will likely arrive late', alternatives, late: true };
}

function reasonFor(o: ModeOption, walkOk: boolean): string {
  switch (o.mode) {
    case 'walk':
      return o.indoor ? 'Indoor walk' : 'Walkable';
    case 'shuttle':
      return walkOk ? 'Shuttle is quicker' : 'Too far to walk comfortably; shuttle runs between these venues';
    case 'monorail':
      return 'Monorail is the quickest connection (free with your badge)';
    default:
      return '';
  }
}

function mode(m: Mode): string {
  return m;
}

/** When the monorail last closed (or will close) for the service day containing t. */
function closingLabel(world: World, t: number): string {
  const { weekday, date } = epochToLocal(t, world.tz);
  const today = world.logistics.monorail.hours[String(weekday)];
  // Before today's opening, the relevant service day is yesterday's (after-midnight close).
  const useYesterday = today ? t < zonedToEpoch(date, today.open, world.tz) : true;
  const d = useYesterday ? addDays(date, -1) : date;
  const h = world.logistics.monorail.hours[String(useYesterday ? (weekday + 6) % 7 : weekday)];
  if (!h) return 'this hour';
  const close = h.closeNextDay ? zonedToEpoch(addDays(d, 1), h.close, world.tz) : zonedToEpoch(d, h.close, world.tz);
  return formatTime(close, world.tz).replace(/^12am$/, 'midnight');
}

function isConferenceHours(world: World, t: number): boolean {
  return within(world.shuttleWindows, t) || within(world.replayWindows, t);
}

/** Steps for a leg's walking distance. */
export function stepsFor(world: World, walkKm: number): number {
  return Math.round(walkKm * world.logistics.walking.stepsPerKm);
}
