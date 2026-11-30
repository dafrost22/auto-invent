import type {
  CampusCollection,
  FormatInfo,
  Logistics,
  LngLat,
  PathsData,
  PlaceProps,
  PropertyProps,
  PropertyRole,
  RoutedPath,
  ServiceWindow,
  TransitCollection,
  TransitStopProps,
} from './data-types';
import { windowToEpochs } from './time';

/** A routable location: a campus property, a place (airport, re:Play), or an ad-hoc point. */
export type Place = {
  id: string;
  name: string;
  point: LngLat;
  kind: 'property' | 'place' | 'point';
  role?: PropertyRole;
  shuttleStop: boolean;
  officialNumber?: number;
  nearestMonorailStationId?: string;
  category?: PlaceProps['category'];
};

export type Stop = { id: string; name: string; point: LngLat; sequence?: number; serves: string[] };

/** Everything the planner knows about the physical world, with windows resolved to instants. */
export type World = {
  tz: string;
  places: Map<string, Place>;
  properties: Place[];
  monorailStations: Stop[];
  logistics: Logistics;
  formats: Map<string, FormatInfo>;
  /** Lower-cased alias → property id. */
  aliases: Map<string, string>;
  /** Shuttle service as [start, end) instants, with the stops served when it's a limited service. */
  shuttleWindows: Array<[number, number, ReadonlySet<string>?]>;
  replayWindows: Array<[number, number, ReadonlySet<string>?]>;
  walkable: Set<string>;
  indoor: Map<string, { minutes: number; note: string }>;
  /** Real walking and driving paths (keyed by pairKey), when data/paths.json is loaded. */
  walkPaths: Map<string, RoutedPath>;
  drivePaths: Map<string, RoutedPath>;
  /** The track or route each transit line follows, for drawing rides. */
  monorailLine: LngLat[];
};

export type WorldInput = {
  campus: CampusCollection;
  monorail?: TransitCollection;
  logistics: Logistics;
  formats: FormatInfo[];
  paths?: PathsData;
};

export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function buildWorld(input: WorldInput): World {
  const tz = input.logistics.timezone;
  const places = new Map<string, Place>();
  const properties: Place[] = [];
  const aliases = new Map<string, string>();

  for (const f of input.campus.features) {
    const p = f.properties;
    if (p.kind === 'property') {
      const prop = p as PropertyProps;
      const place: Place = {
        id: prop.id,
        name: prop.name,
        point: prop.hub,
        kind: 'property',
        role: prop.role,
        shuttleStop: prop.shuttleStop,
        officialNumber: prop.officialNumber,
        ...(prop.nearestMonorailStationId ? { nearestMonorailStationId: prop.nearestMonorailStationId } : {}),
      };
      places.set(place.id, place);
      properties.push(place);
      for (const a of [prop.name, prop.id, ...prop.aliases]) aliases.set(normalizeName(a), prop.id);
    } else if (p.kind === 'place' && f.geometry.type === 'Point') {
      const pl = p as PlaceProps;
      places.set(pl.id, {
        id: pl.id,
        name: pl.name,
        point: f.geometry.coordinates as LngLat,
        kind: 'place',
        shuttleStop: pl.id === 'replay-grounds',
        category: pl.category,
      });
      // Event grounds take catalog labels too ("Allegiant Stadium" for re:Play and the 5K).
      if (pl.category === 'event-grounds') aliases.set(normalizeName(pl.name), pl.id);
    }
  }

  const stops = (c?: TransitCollection): Stop[] =>
    (c?.features ?? [])
      .filter((f) => f.properties.kind === 'stop' && f.geometry.type === 'Point')
      .map((f) => {
        const s = f.properties as TransitStopProps;
        return {
          id: s.id,
          name: s.name,
          point: (f.geometry as GeoJSON.Point).coordinates as LngLat,
          serves: s.servesPropertyIds,
          ...(s.sequence !== undefined ? { sequence: s.sequence } : {}),
        };
      })
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  const L = input.logistics;
  return {
    tz,
    places,
    properties,
    monorailStations: stops(input.monorail),
    logistics: L,
    formats: new Map(input.formats.map((f) => [f.type.toLowerCase(), f])),
    aliases,
    shuttleWindows: L.shuttle.windows.map((w) => serviceWindow(w, tz)),
    replayWindows: L.shuttle.replayWindows.map((w) => serviceWindow(w, tz)),
    walkable: new Set(L.walkablePairs.map(([a, b]) => pairKey(a, b))),
    indoor: new Map(L.indoorConnectors.map((c) => [pairKey(c.from, c.to), { minutes: c.minutes, note: c.note }])),
    walkPaths: new Map(Object.entries(input.paths?.walk ?? {})),
    drivePaths: new Map(Object.entries(input.paths?.drive ?? {})),
    monorailLine: lineOf(input.monorail),
  };
}

function lineOf(c?: TransitCollection): LngLat[] {
  const f = c?.features.find((x) => x.properties.kind === 'line' && x.geometry.type === 'LineString');
  return f ? ((f.geometry as GeoJSON.LineString).coordinates as LngLat[]) : [];
}

/** The routed path from a to b (running a → b), if the path data has one. */
export function routedPath(world: World, mode: 'walk' | 'drive', a: string, b: string): RoutedPath | undefined {
  const p = (mode === 'walk' ? world.walkPaths : world.drivePaths).get(pairKey(a, b));
  if (!p) return undefined;
  return a < b ? p : { km: p.km, coordinates: [...p.coordinates].reverse() };
}

export function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|resort|hotel|and casino|casino|las vegas)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Maps a catalog `venue` string (free text) to a campus property id, or null if unknown. */
function serviceWindow(w: ServiceWindow, tz: string): [number, number, ReadonlySet<string>?] {
  const [s, e] = windowToEpochs(w, tz);
  return w.stops?.length ? [s, e, new Set(w.stops)] : [s, e];
}

/** Used when the logistics data doesn't say (hand-made test worlds, older data). */
const RESERVED_SEATING = { releaseMin: 10, arriveMin: 15 };

/**
 * A reserved seat is only held until shortly before the start. For a session starting at `start`:
 * when to be seated, and when an empty reserved seat goes to the walk-up line.
 */
export function seatHold(world: World, start: number): { arriveBy: number; releasedAt: number; arriveMin: number; releaseMin: number } {
  const r = world.logistics.reservedSeating ?? RESERVED_SEATING;
  // Never plan to arrive after the seat has gone, whatever the data says.
  const arriveMin = Math.max(r.arriveMin, r.releaseMin);
  return { arriveBy: start - arriveMin * 60_000, releasedAt: start - r.releaseMin * 60_000, arriveMin, releaseMin: r.releaseMin };
}

/** re:Play from the official program (time and place), as a commitment the attendee can add. */
export function replayCommitment(world: World): { id: string; title: string; start: number; end: number; placeId: string; kind: 'party' } | null {
  const b = world.logistics.program.find((p) => p.id === 'replay');
  if (!b) return null;
  const [start, end] = windowToEpochs(b, world.tz);
  return { id: 'replay', title: b.title, start, end, placeId: b.locations[0] ?? 'replay-grounds', kind: 'party' };
}

export function resolveVenue(world: World, venue: string | undefined | null): string | null {
  if (!venue) return null;
  const n = normalizeName(venue);
  const exact = world.aliases.get(n);
  if (exact) return exact;
  // Longest alias contained in the venue string wins ("Venetian Expo, Level 2" → venetian).
  let best: { id: string; len: number } | null = null;
  for (const [alias, id] of world.aliases) {
    if (alias.length >= 3 && n.includes(alias) && (!best || alias.length > best.len)) best = { id, len: alias.length };
  }
  return best?.id ?? null;
}

export function formatInfo(world: World, type: string | undefined): FormatInfo | undefined {
  return type ? world.formats.get(type.toLowerCase()) : undefined;
}
