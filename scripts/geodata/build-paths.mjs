#!/usr/bin/env node
/**
 * Builds data/paths.json: real walking and driving paths between the places auto:Invent routes
 * between, so the map draws legs along sidewalks, footbridges and roads (not straight lines
 * through casinos) and the planner times walks by their real length.
 *
 *   walk   property <-> property (up to ~2.2 km apart), property <-> its monorail stations,
 *          re:Play <-> nearby properties and stations
 *   drive  every pair of properties, re:Play and the airport (shuttles and cabs)
 *
 * Usage (from the repo root, Node >= 22, no dependencies):
 *
 *   node scripts/geodata/build-paths.mjs [--cache <dir>]
 *
 * Routes come from the OSRM servers run by FOSSGIS on OpenStreetMap data
 * (https://routing.openstreetmap.de), at most one request a second, with responses cached in
 * --cache (default .cache/paths, gitignored) so a rerun only asks for what's missing.
 * Paths are simplified (Douglas-Peucker, 3 m) and rounded to 6 decimals.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USER_AGENT = 'auto-invent-hackathon-geodata/0.1 (contact: repo owner)';
const ROUTERS = {
  walk: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot',
  drive: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
};
const WALK_PAIR_MAX_KM = 2.2; // straight line; walks longer than this are never planned
const STATION_MAX_KM = 1.4; // matches the planner's cap for a property's named station
const SIMPLIFY_M = 3;
const MIN_INTERVAL_MS = 1100;
const SNAP_DETOUR = 1.45; // matches logistics.walking.detourFactor

const args = process.argv.slice(2);
const cacheDir = path.resolve(REPO, args.includes('--cache') ? args[args.indexOf('--cache') + 1] : '.cache/paths');
fs.mkdirSync(cacheDir, { recursive: true });

const read = (p) => JSON.parse(fs.readFileSync(path.join(REPO, p), 'utf8'));
const campus = read('data/campus.geo.json');
const monorail = read('data/transit/monorail.geo.json');

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

const nodes = new Map();
for (const f of campus.features) {
  const p = f.properties;
  if (p.kind === 'property') nodes.set(p.id, { id: p.id, point: p.hub, kind: 'property', station: p.nearestMonorailStationId });
  else if (p.kind === 'place' && f.geometry.type === 'Point') nodes.set(p.id, { id: p.id, point: f.geometry.coordinates, kind: 'place', category: p.category });
}
for (const f of monorail.features) if (f.properties.kind === 'stop') nodes.set(f.properties.id, { id: f.properties.id, point: f.geometry.coordinates, kind: 'monorail' });

const km = (a, b) => {
  const R = 6371;
  const r = (x) => (x * Math.PI) / 180;
  const dLat = r(b[1] - a[1]);
  const dLon = r(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[1])) * Math.cos(r(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const all = [...nodes.values()];
const props = all.filter((n) => n.kind === 'property');
const replay = all.filter((n) => n.category === 'event-grounds');
const airports = all.filter((n) => n.category === 'airport');
const stations = all.filter((n) => n.kind === 'monorail');

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const walkPairs = new Set();
const drivePairs = new Set();
for (const a of props) for (const b of props) if (a.id < b.id && km(a.point, b.point) <= WALK_PAIR_MAX_KM) walkPairs.add(pairKey(a.id, b.id));
// re:Play at Allegiant Stadium is a walk from the south end of the Strip (over the I-15 bridges).
for (const a of replay) for (const b of props) if (km(a.point, b.point) <= WALK_PAIR_MAX_KM) walkPairs.add(pairKey(a.id, b.id));
for (const a of [...props, ...replay]) {
  for (const s of stations) if (s.id === a.station || km(a.point, s.point) <= STATION_MAX_KM) walkPairs.add(pairKey(a.id, s.id));
}
const driveNodes = [...props, ...replay, ...airports];
for (const a of driveNodes) for (const b of driveNodes) if (a.id < b.id) drivePairs.add(pairKey(a.id, b.id));

// ---------------------------------------------------------------------------
// Routing (cached, rate-limited)
// ---------------------------------------------------------------------------

let last = 0;
async function route(mode, a, b) {
  const file = path.join(cacheDir, `${mode}-${a.id}--${b.id}.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    // A cached route records the points it was routed between, so moving a place (re:Play went
    // from the Festival Grounds to Allegiant Stadium) gets a fresh route, not the old one re-ended.
    const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
    if (!cached.from || (same(cached.from, a.point) && same(cached.to, b.point))) return cached;
  }
  const wait = last + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const url = `${ROUTERS[mode]}/${a.point.join(',')};${b.point.join(',')}?overview=full&geometries=geojson`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT } });
    if (res.ok) {
      const json = await res.json();
      if (json.code !== 'Ok' || !json.routes?.[0]) throw new Error(`${mode} ${a.id} -> ${b.id}: ${json.code}`);
      const r = json.routes[0];
      const out = { from: a.point, to: b.point, distance: r.distance, coordinates: r.geometry.coordinates };
      fs.writeFileSync(file, JSON.stringify(out));
      return out;
    }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`${mode} ${a.id} -> ${b.id}: router unavailable`);
}

// Douglas-Peucker in local metres.
function simplify(coords) {
  if (coords.length <= 2) return coords;
  const lat0 = (coords[0][1] * Math.PI) / 180;
  const xy = coords.map(([lng, lat]) => [lng * 111320 * Math.cos(lat0), lat * 110540]);
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, ay] = xy[s];
    const [bx, by] = xy[e];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let worst = -1;
    let at = -1;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs((bx - ax) * (ay - xy[i][1]) - (ax - xy[i][0]) * (by - ay)) / len;
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > SIMPLIFY_M) {
      keep[at] = 1;
      stack.push([s, at], [at, e]);
    }
  }
  return coords.filter((_, i) => keep[i]).map(([lng, lat]) => [Math.round(lng * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6]);
}

const SNAP_WARN_KM = 0.35;
const SNAP_FAIL_KM = 1;
const snapWarnings = [];

async function build(mode, pairs) {
  const out = {};
  let n = 0;
  for (const key of [...pairs].sort()) {
    const [a, b] = key.split('|').map((id) => nodes.get(id));
    const r = await route(mode, a, b);
    // The router measures from the nearest street or footway; our points (entrances, platforms)
    // are often inside the property. Add those stretches, with the usual indoor detour, and
    // anchor the path at our own points so legs join up.
    const snap = km(a.point, r.coordinates[0]) + km(r.coordinates.at(-1), b.point);
    // A route that ends far from our point was snapped to the wrong road (a stadium's centre
    // snapped to the freeway beside it) or is stale: joining it up would draw a long straight line.
    if (snap > SNAP_FAIL_KM) throw new Error(`${mode} ${key}: the routed path ends ${snap.toFixed(2)} km from our points; move the point to an entrance or clear its cache`);
    if (snap > SNAP_WARN_KM) snapWarnings.push(`${mode} ${key}: ${(snap * 1000).toFixed(0)} m from the nearest road`);
    const coords = simplify([a.point, ...r.coordinates, b.point]);
    out[key] = { km: Math.round(r.distance + snap * 1000 * SNAP_DETOUR) / 1000, coordinates: coords };
    if (++n % 25 === 0) console.log(`  ${mode}: ${n}/${pairs.size}`);
  }
  return out;
}

console.log(`walk pairs: ${walkPairs.size}, drive pairs: ${drivePairs.size} (cache: ${path.relative(REPO, cacheDir)})`);
const walk = await build('walk', walkPairs);
const drive = await build('drive', drivePairs);
if (snapWarnings.length) console.warn(`far from a road (check these points):\n  ${snapWarnings.join('\n  ')}`);
const data = {
  metadata: {
    attribution: '© OpenStreetMap contributors, ODbL',
    license: 'ODbL-1.0',
    router: 'OSRM (FOSSGIS, routing.openstreetmap.de): foot and car profiles',
    asOf: new Date().toISOString().slice(0, 10),
    description:
      'Walking and driving paths between campus places, keyed "a|b" with ids sorted; coordinates run from a to b. km is the routed length.',
  },
  walk,
  drive,
};
fs.writeFileSync(path.join(REPO, 'data/paths.json'), JSON.stringify(data));
const size = fs.statSync(path.join(REPO, 'data/paths.json')).size;
console.log(`wrote data/paths.json: ${Object.keys(walk).length} walks, ${Object.keys(drive).length} drives, ${(size / 1024).toFixed(0)} KB`);
