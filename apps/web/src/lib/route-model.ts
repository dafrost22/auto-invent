import { legPath, type Catalog, type DayPlan, type LngLat, type TravelItem, type World } from '@auto-invent/core';
import type { FlowMode } from './flow';

/** One drawn stretch of a trip. `offset` (px, right of travel) keeps overlapping trips apart. */
export type RoutePartProps = { pid: number; trip: number; part: number; mode: FlowMode; offset: number; indoor: boolean };
export type RouteFeatures = GeoJSON.FeatureCollection<GeoJSON.LineString, RoutePartProps>;

export type RouteTrip = {
  n: number;
  item: TravelItem;
  parts: Array<{ mode: FlowMode; coordinates: LngLat[]; indoor: boolean }>;
  bounds: [LngLat, LngLat];
};

export type RouteStopEntry = { start: number; end: number; label: string; code?: string; sessionId?: string };
/** A visit to one place. A place visited twice in a day has two stops (2 and 5) on one marker. */
export type RouteStop = { n: number; placeId: string; entries: RouteStopEntry[] };

export type DayRoute = { trips: RouteTrip[]; stops: RouteStop[]; features: RouteFeatures };

/**
 * The day's route for the map and its rail: every trip split into the parts you travel
 * differently, each assigned a lane so trips along the same street don't sit on top of each other.
 * Lines are drawn a little to the right of their direction of travel, like traffic, so a trip there
 * and the trip back separate on their own. Trips heading the same way down the same street get
 * the next lane out.
 */
export function buildRoute(world: World, day: DayPlan | undefined, catalog: Catalog | null): DayRoute {
  const trips: RouteTrip[] = [];
  const stops: RouteStop[] = [];
  for (const i of day?.items ?? []) {
    if (i.kind === 'travel') {
      const parts = legPath(world, i.leg).map((p) => ({ mode: p.mode, coordinates: p.coordinates, indoor: !!p.indoor }));
      if (!parts.length) continue;
      trips.push({ n: trips.length + 1, item: i, parts, bounds: boundsOf(parts.flatMap((p) => p.coordinates)) });
    } else if (i.kind === 'session' || i.kind === 'commitment') {
      const s = i.kind === 'session' ? catalog?.byId.get(i.sessionId) : undefined;
      const entry: RouteStopEntry =
        i.kind === 'session'
          ? { start: i.start, end: i.end, label: s?.title ?? i.sessionId, ...(s ? { code: s.code } : {}), sessionId: i.sessionId }
          : { start: i.start, end: i.end, label: i.title };
      const last = stops[stops.length - 1];
      if (last && last.placeId === i.placeId) last.entries.push(entry);
      else stops.push({ n: stops.length + 1, placeId: i.placeId, entries: [entry] });
    }
  }

  const placed: Array<{ xy: XY[]; lane: number }> = [];
  const features: RouteFeatures['features'] = [];
  let pid = 0;
  for (const t of trips) {
    t.parts.forEach((p, k) => {
      const xy = project(p.coordinates);
      const taken = new Set(placed.filter((q) => sharesStreet(xy, q.xy)).map((q) => q.lane));
      let lane = 0;
      while (taken.has(lane)) lane++;
      placed.push({ xy, lane });
      const walk = p.mode === 'walk';
      features.push({
        type: 'Feature',
        id: ++pid,
        properties: { pid, trip: t.n, part: k, mode: p.mode, offset: (walk ? 3 : 4) + lane * (walk ? 6 : 8), indoor: p.indoor },
        geometry: { type: 'LineString', coordinates: p.coordinates },
      });
    });
  }
  return { trips, stops, features: { type: 'FeatureCollection', features } };
}

// ---------------------------------------------------------------------------
// Geometry in local metres
// ---------------------------------------------------------------------------

type XY = [number, number];
const LAT0 = (36.12 * Math.PI) / 180;
const toXY = ([lng, lat]: LngLat): XY => [lng * 111320 * Math.cos(LAT0), lat * 110540];
const project = (coords: LngLat[]) => coords.map(toXY);

/** Samples every ~12 m along a line, with the direction of travel at each sample. */
function samples(xy: XY[], step = 12): Array<{ p: XY; dir: XY }> {
  const out: Array<{ p: XY; dir: XY }> = [];
  for (let i = 0; i < xy.length - 1; i++) {
    const [ax, ay] = xy[i]!;
    const [bx, by] = xy[i + 1]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (len === 0) continue;
    const dir: XY = [(bx - ax) / len, (by - ay) / len];
    for (let d = 0; d < len; d += step) out.push({ p: [ax + dir[0] * d, ay + dir[1] * d], dir });
  }
  return out;
}

/**
 * Do two lines run down the same street in the same direction? A trip coming back the other way
 * is fine: it sits on its own right-hand side.
 */
function sharesStreet(a: XY[], b: XY[], tolM = 14): boolean {
  const pts = samples(a);
  if (!pts.length) return false;
  let shared = 0;
  for (const { p, dir } of pts) {
    for (let i = 0; i < b.length - 1; i++) {
      const [ax, ay] = b[i]!;
      const [bx, by] = b[i + 1]!;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
      const d = Math.hypot(p[0] - (ax + dx * t), p[1] - (ay + dy * t));
      if (d <= tolM) {
        const len = Math.sqrt(len2);
        if ((dir[0] * dx + dir[1] * dy) / len > 0.3) shared++;
        break;
      }
    }
  }
  return shared >= Math.max(3, pts.length * 0.25);
}

function boundsOf(coords: LngLat[]): [LngLat, LngLat] {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of coords) [w, s, e, n] = [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)];
  return [
    [w, s],
    [e, n],
  ];
}
