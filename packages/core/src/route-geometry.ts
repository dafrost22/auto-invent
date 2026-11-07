import type { LngLat } from './data-types';
import { haversineKm } from './geo';
import type { Leg, Mode } from './travel';
import { pairKey, routedPath, type Place, type Stop, type World } from './world';

/** One stretch of a leg travelled one way, running in the direction of travel. */
export type PathPart = {
  mode: Exclude<Mode, 'stay'>;
  coordinates: LngLat[];
  /** True when the line follows a real routed path or track, not a straight line. */
  routed: boolean;
  /** An indoor walk between connected resorts (drawn direct: the street route goes around them). */
  indoor?: boolean;
};

/**
 * The path a leg follows on the map: a walk along sidewalks and footbridges, a shuttle or cab
 * along roads, and a monorail ride as the walk to the station, the ride along the line,
 * and the walk from the stop. Every part runs from where you are to where you're going.
 */
export function legPath(world: World, leg: Leg): PathPart[] {
  const a = world.places.get(leg.from);
  const b = world.places.get(leg.to);
  if (!a || !b || leg.mode === 'stay') return [];

  if (leg.mode === 'walk') return [walkPart(world, a.id, a.point, b.id, b.point)];

  if (leg.mode === 'monorail') {
    const stops = world.monorailStations;
    const line = world.monorailLine;
    const [sa, sb] = leg.via ? leg.via.map((id) => stops.find((s) => s.id === id)) : [stopFor(stops, a), stopFor(stops, b)];
    if (!sa || !sb) return [{ mode: leg.mode, coordinates: [a.point, b.point], routed: false }];
    return [
      walkPart(world, a.id, a.point, sa.id, sa.point),
      { mode: leg.mode, coordinates: line.length > 1 ? sliceLine(line, sa.point, sb.point) : [sa.point, sb.point], routed: line.length > 1 },
      walkPart(world, sb.id, sb.point, b.id, b.point),
    ];
  }

  // Shuttle, cab, accessible ride: by road.
  const road = routedPath(world, 'drive', a.id, b.id);
  return [{ mode: leg.mode, coordinates: road?.coordinates ?? [a.point, b.point], routed: !!road }];
}

/** A routed street path this much longer than an indoor connector's walk goes around the resorts, not through them. */
const INDOOR_STRETCH = 1.5;

function walkPart(world: World, fromId: string, from: LngLat, toId: string, to: LngLat): PathPart {
  const p = routedPath(world, 'walk', fromId, toId);
  const indoor = world.indoor.get(pairKey(fromId, toId));
  if (indoor) {
    const indoorKm = (indoor.minutes / 60) * world.logistics.walking.speedKmh;
    if (!p || p.km > indoorKm * INDOOR_STRETCH) return { mode: 'walk', coordinates: [from, to], routed: false, indoor: true };
    return { mode: 'walk', coordinates: p.coordinates, routed: true, indoor: true };
  }
  return { mode: 'walk', coordinates: p?.coordinates ?? [from, to], routed: !!p };
}

/** The property's named stop, else the nearest one (for plans saved before legs recorded their stops). */
function stopFor(stops: Stop[], p: Place): Stop | undefined {
  return stops.find((s) => s.id === p.nearestMonorailStationId) ?? [...stops].sort((x, y) => haversineKm(p.point, x.point) - haversineKm(p.point, y.point))[0];
}

/** The part of a line between two points near it, running from the first to the second. */
export function sliceLine(line: LngLat[], from: LngLat, to: LngLat): LngLat[] {
  const a = project(line, from);
  const b = project(line, to);
  const forward = a.seg < b.seg || (a.seg === b.seg && a.t <= b.t);
  const mid = forward ? line.slice(a.seg + 1, b.seg + 1) : line.slice(b.seg + 1, a.seg + 1).reverse();
  const out: LngLat[] = [];
  for (const p of [from, a.point, ...mid, b.point, to]) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
}

/** The closest point on a line to p: which segment, how far along it (0–1), and the point. */
function project(line: LngLat[], p: LngLat): { seg: number; t: number; point: LngLat } {
  const k = Math.cos((p[1] * Math.PI) / 180); // degrees of longitude are shorter here
  let best = { seg: 0, t: 0, point: line[0]!, d: Infinity };
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i]!;
    const [bx, by] = line[i + 1]!;
    const dx = (bx - ax) * k;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (((p[0] - ax) * k) * dx + (p[1] - ay) * dy) / len2));
    const qx = ax + (bx - ax) * t;
    const qy = ay + (by - ay) * t;
    const d = ((p[0] - qx) * k) ** 2 + (p[1] - qy) ** 2;
    if (d < best.d) best = { seg: i, t, point: [qx, qy], d };
  }
  return { seg: best.seg, t: best.t, point: best.point };
}
