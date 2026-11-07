#!/usr/bin/env node
/**
 * Rebuilds the auto:Invent map layers from OpenStreetMap:
 *
 *   data/campus.geo.json            20 official campus properties + places
 *   data/transit/monorail.geo.json  Las Vegas Monorail line + 7 stations
 *
 * Usage (from the repo root, Node >= 22, no dependencies):
 *
 *   node scripts/geodata/fetch-osm.mjs [--cache <dir>]
 *
 *   --cache <dir>  keep the raw Overpass responses in <dir> and reuse them on the next run
 *                  (handy while tuning; omit it to fetch fresh data).
 *
 * It makes two Overpass requests (https://overpass-api.de, falling back to overpass.kumi.systems).
 * Everything that needs judgment (ids, official numbers, roles, which OSM elements make up each
 * property, which entrance is the routing hub) lives in the tables below. The rest is computed:
 * footprints are the union of the listed OSM parts (rasterised at 1 m, closed/opened by a few
 * metres to merge touching buildings and drop slivers, then Douglas-Peucker simplified at 4 m and
 * rounded to 6 decimals). Output only changes when OSM changes.
 *
 * Data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AS_OF = '2026-11-06';
const ATTRIBUTION = '© OpenStreetMap contributors, ODbL';
const USER_AGENT = 'auto-invent-hackathon-geodata/0.1 (contact: repo owner)';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

// Las Vegas bbox used by validation: lng -115.25..-115.10, lat 36.05..36.17.
const BBOX = { minLng: -115.25, maxLng: -115.1, minLat: 36.05, maxLat: 36.17 };

// Walking assumptions for "serves on foot" (straight-line distance x detour factor).
const WALK_DETOUR = 1.3;
const MONORAIL_MAX_WALK_M = 800; // nearestMonorailStationId: station -> nearest edge of the footprint
const MONORAIL_SERVES_WALK_M = 500; // servesPropertyIds: this close, or the property's nearest station

// ---------------------------------------------------------------------------
// Hand-curated tables
// ---------------------------------------------------------------------------

/**
 * Official 2026 campus map numbering. `parts` are OSM elements (w = way, r = relation) whose union
 * is the footprint; `exclude` is subtracted. `primary` is the element linked in provenance.sourceUrl.
 * `hub`: { node } = an OSM entrance/POI node, or { centroidOf } = interior point of an OSM element.
 */
const PROPERTIES = [
  {
    id: 'encore', officialNumber: 1, name: 'Encore', role: 'venue-hotel', shuttleStop: true,
    aliases: ['Encore Las Vegas', 'Encore at Wynn', 'Encore at Wynn Las Vegas', 'Encore Resort'],
    primary: 'w27910891', parts: ['w135291730', 'w27910891', 'w156626862'],
    hub: { node: 13203617441, note: 'hub: OSM entrance node on the east porte-cochère (Encore Resort Blvd), the side of the resort with the meeting space; OSM does not tag a specific convention entrance' },
  },
  {
    id: 'wynn', officialNumber: 2, name: 'Wynn', role: 'venue-hotel', shuttleStop: true,
    // The catalog labels the shared Wynn/Encore convention area "Wynn/Encore" (and the agenda
    // "Wynn | Encore"): it maps here.
    aliases: ['Wynn Las Vegas', 'The Wynn', 'Wynn Resort', 'Wynn Convention Center', 'Wynn/Encore', 'Wynn | Encore'],
    primary: 'w205501268', parts: ['w205501268', 'w111322055', 'w111413431', 'w1085922690', 'w1085920802'], exclude: ['w135291730'], closeR: 8,
    hub: { centroidOf: 'w1085920802', note: 'hub: centre of the round building at the south-east end of the convention wing (OSM way/1085920802), taken to be the "grand rotunda entrance" of the 2020 convention expansion; untagged in OSM. The catalog labels the shared Wynn/Encore convention area "Wynn/Encore"; it maps here (Encore is ~7 min away indoors)' },
  },
  {
    id: 'venetian', officialNumber: 3, name: 'The Venetian', role: 'venue-hotel', shuttleStop: true,
    aliases: ['The Venetian Resort', 'The Venetian Resort Las Vegas', 'The Venetian Las Vegas', 'Venetian', 'The Palazzo', 'Palazzo', 'Venetian Expo', 'The Venetian Expo', 'Sands Expo', 'Venetian Convention and Expo Center'],
    primary: 'r7770314', parts: ['r7770314', 'w180584269', 'w111367819'],
    hub: { node: 12407196268, note: 'hub: OSM node "The Venetian Convention Center" (amenity=conference_centre) on the Expo/convention side' },
  },
  {
    id: 'caesars-forum', officialNumber: 4, name: 'Caesars Forum', role: 'venue', shuttleStop: true,
    aliases: ['CAESARS FORUM', 'Caesars Forum Conference Center', 'Caesars Forum Las Vegas'],
    primary: 'w762169780', parts: ['w762169780'],
    hub: { node: 9938373134, note: 'hub: OSM entrance=main door in the middle of the south façade (Forum Event Plaza side)' },
  },
  {
    id: 'caesars-palace', officialNumber: 5, name: 'Caesars Palace', role: 'venue-hotel', shuttleStop: true,
    aliases: ['Caesars Palace Las Vegas', 'Caesars Palace Hotel & Casino', 'Caesars Palace Conference Center'],
    primary: 'w115672893', parts: ['w495449303', 'w115672893'],
    hub: { centroidOf: 'w134949715', note: 'hub: interior point of the Caesars Palace Convention Center (OSM way/134949715); no convention entrance node in OSM' },
  },
  {
    id: 'mgm-grand', officialNumber: 6, name: 'MGM Grand', role: 'venue-hotel', shuttleStop: true,
    aliases: ['MGM Grand Hotel & Casino', 'MGM Grand Las Vegas', 'MGM Grand Conference Center'],
    primary: 'w116770006', parts: ['w501625341'], exclude: ['w135028668'],
    hub: { centroidOf: 'w27897924', note: 'hub: interior point of the MGM Grand Conference Center building (OSM way/27897924); no conference-center entrance node in OSM' },
    footprintNote: 'footprint: OSM site outline way/501625341 (includes the Garden Arena, Conference Center and garages) minus The Signature site way/135028668',
  },
  {
    id: 'fontainebleau', officialNumber: 7, name: 'Fontainebleau', role: 'hotel', shuttleStop: false,
    aliases: ['Fontainebleau Las Vegas', 'Fontainebleau Resort'],
    primary: 'w134068317', parts: ['w134068317'],
    hub: { node: 14090738042, note: 'hub: westernmost OSM entrance node (Strip side); no lobby entrance tagged' },
  },
  {
    id: 'treasure-island', officialNumber: 8, name: 'Treasure Island', role: 'hotel', shuttleStop: false,
    aliases: ['TI', 'Treasure Island Hotel & Casino', 'Treasure Island Las Vegas'],
    primary: 'w33959894', parts: ['w33959894'],
    hub: { node: 1316507408, note: 'hub: easternmost OSM entrance node (Strip side)' },
  },
  {
    id: 'harrahs', officialNumber: 9, name: "Harrah's", role: 'hotel', shuttleStop: false,
    aliases: ["Harrah's Las Vegas", 'Harrahs', 'Harrahs Las Vegas'],
    primary: 'w128622185', parts: ['w128622185', 'w111367828', 'w128632721', 'w128632722', 'w442763644'],
    hub: { node: 14116531688, note: 'hub: OSM entrance node on the Strip façade' },
  },
  {
    id: 'linq', officialNumber: 10, name: 'The LINQ', role: 'hotel', shuttleStop: false,
    aliases: ['The LINQ Hotel + Experience', 'The LINQ Hotel & Casino', 'LINQ', 'The Linq', 'LINQ Hotel'],
    primary: 'w115771295', parts: ['w115771295', 'w115773426'],
    hub: { node: 14109362567, note: 'hub: OSM entrance node nearest the Strip' },
  },
  {
    id: 'flamingo', officialNumber: 11, name: 'Flamingo', role: 'hotel', shuttleStop: false,
    aliases: ['Flamingo Las Vegas', 'The Flamingo', 'Flamingo Hotel & Casino'],
    primary: 'w116761428', parts: ['w116761428', 'w310585854', 'w115766962', 'w115766957', 'w115766969'],
    hub: { node: 4049395577, note: 'hub: OSM entrance node nearest the Strip' },
  },
  {
    id: 'bellagio', officialNumber: 12, name: 'Bellagio', role: 'hotel', shuttleStop: false,
    aliases: ['Bellagio Las Vegas', 'Bellagio Hotel & Casino', 'The Bellagio'],
    primary: 'r1599958', parts: ['r1599958', 'w25723910'],
    hub: { node: 14108446998, note: 'hub: OSM entrance node nearest the Strip (north-east corner)' },
  },
  {
    id: 'vdara', officialNumber: 13, name: 'Vdara', role: 'hotel', shuttleStop: false,
    aliases: ['Vdara Hotel & Spa', 'Vdara Hotel', 'Vdara Las Vegas'],
    primary: 'r20214578', parts: ['r20214578'],
    hub: { node: 664666134, note: 'hub: OSM entrance=main node (main entrance, just outside the tower outline)' },
  },
  {
    id: 'cosmopolitan', officialNumber: 14, name: 'The Cosmopolitan', role: 'hotel', shuttleStop: false,
    aliases: ['The Cosmopolitan of Las Vegas', 'Cosmopolitan', 'Cosmopolitan of Las Vegas', 'Cosmo'],
    primary: 'w134795273', parts: ['w1212809711', 'w472669744', 'w27897905', 'w134795273', 'w699020452', 'w699020450', 'w27897904', 'w699020451', 'w699020453', 'w699020449'],
    hub: { centroidOf: 'w134795273', note: 'hub: interior point of the OSM element tagged as the hotel (way/134795273, Strip side); no entrance node in OSM' },
  },
  {
    id: 'horseshoe', officialNumber: 15, name: 'Horseshoe', role: 'hotel', shuttleStop: false,
    aliases: ['Horseshoe Las Vegas', "Bally's", "Bally's Las Vegas", 'Ballys'],
    primary: 'w116867081', parts: ['w116867081'],
    hub: { node: 13203911769, note: 'hub: OSM entrance=main node (Strip side)' },
  },
  {
    id: 'paris', officialNumber: 16, name: 'Paris', role: 'hotel', shuttleStop: false,
    aliases: ['Paris Las Vegas', 'Paris Hotel & Casino', 'Paris Las Vegas Hotel & Casino'],
    primary: 'w33974140', parts: ['w33974140', 'w27831697', 'w27831699'],
    hub: { node: 13203973797, note: 'hub: OSM entrance=main node (Strip side)' },
  },
  {
    id: 'planet-hollywood', officialNumber: 17, name: 'Planet Hollywood', role: 'hotel', shuttleStop: false,
    aliases: ['Planet Hollywood Las Vegas', 'Planet Hollywood Resort & Casino', 'Planet Hollywood Resort and Casino'],
    primary: 'w134921373', parts: ['r1606512', 'w134921373'],
    hub: { node: 4996312066, note: 'hub: OSM entrance=main node (Strip side)' },
    footprintNote: 'footprint: union of the hotel tower way/134921373 and the resort/Miracle Mile Shops building relation/1606512',
  },
  {
    id: 'aria', officialNumber: 18, name: 'ARIA', role: 'hotel', shuttleStop: false,
    aliases: ['ARIA Resort & Casino', 'Aria', 'Aria Resort & Casino', 'ARIA Las Vegas'],
    primary: 'w52175576', parts: ['w52175576'],
    hub: { node: 13207409699, note: 'hub: OSM entrance=main node' },
  },
  {
    id: 'park-mgm', officialNumber: 19, name: 'Park MGM and Nomad Las Vegas', role: 'hotel', shuttleStop: false,
    aliases: ['Park MGM', 'Park MGM/The Reserve', 'Park MGM Las Vegas', 'NoMad Las Vegas', 'Nomad Las Vegas', 'NoMad Hotel Las Vegas'],
    primary: 'w115080290', parts: ['w115080290', 'w27831695'],
    hub: { node: 13207900601, note: 'hub: ground-level OSM entrance node on the Strip side' },
  },
  {
    id: 'signature-mgm', officialNumber: 20, name: 'Signature at MGM Grand', role: 'hotel', shuttleStop: false,
    aliases: ['The Signature at MGM Grand', 'Signature at MGM', 'The Signature'],
    primary: 'w135028668', parts: ['w135028668'],
    hub: { node: 1481425173, note: 'hub: OSM entrance=main node at Tower I' },
    footprintNote: 'footprint: OSM site outline way/135028668 (three towers and grounds)',
  },
];

/** Places. `from` is an OSM element; the point is an interior point of it (or the node). */
const PLACES = [
  { id: 'las-t1', name: 'Harry Reid International Airport Terminal 1', category: 'airport', from: 'w543168097',
    note: 'LAS Terminal 1. Point is the centre of the terminal building, not a specific door.' },
  { id: 'las-t3', name: 'Harry Reid International Airport Terminal 3', category: 'airport', from: 'w143878600',
    note: 'LAS Terminal 3. Point is the centre of the terminal building, not a specific door.' },
  // re:Play 2026 moved to Allegiant Stadium (official agenda, checked 2026-11-06); the id stays
  // `replay-grounds`, the role it plays in the planner. The re:Invent 5K starts there too.
  // The point is the stadium's north-east main entrance (OSM entrance=main on way/691478555), on the
  // Al Davis Way side facing the Strip: the bowl's centre snaps to the I-15 beside it for drives.
  { id: 'replay-grounds', name: 'Allegiant Stadium', category: 'event-grounds', from: 'n6488694298',
    note: 're:Play 2026 venue (Thursday, Dec 3), and the start of the re:Invent 5K (Wednesday, Dec 2). Point: the north-east main entrance, on the Al Davis Way side facing the Strip.' },
  // Named public cafes inside venue properties (all present in OSM).
  { id: 'spot-venetian-expo-cafe-presse', name: 'The Venetian Expo Cafe Presse', category: 'meeting-spot', propertyId: 'venetian', from: 'n12407196270',
    note: 'Coffee bar on the Venetian Expo / convention side.' },
  { id: 'spot-venetian-cafe-pan', name: 'Cafe Pan', category: 'meeting-spot', propertyId: 'venetian', from: 'n4668742162',
    note: 'Cafe inside The Venetian.' },
  { id: 'spot-wynn-terrace-pointe-cafe', name: 'Terrace Pointe Café', category: 'meeting-spot', propertyId: 'wynn', from: 'w182527015',
    note: 'Cafe on the east side of Wynn, towards the convention wing.', osmNameNote: 'OSM name is spelled "Terrace Point Cafê"; the name here follows the resort website' },
  { id: 'spot-wynn-cafe-teatro', name: 'Cafe Teatro', category: 'meeting-spot', propertyId: 'wynn', from: 'n13409229707',
    note: 'Cafe with indoor seating between Wynn and Encore.' },
  { id: 'spot-caesars-palace-cafe-americano', name: 'Cafe Americano', category: 'meeting-spot', propertyId: 'caesars-palace', from: 'n13116255270',
    note: 'Coffee shop inside Caesars Palace.' },
];

/** Monorail stations, south to north. `osm` is the station building (railway=station, station=monorail). */
const MONORAIL = {
  line: { id: 'lv-monorail', name: 'Las Vegas Monorail', color: '#0077C8', relation: 5936155 },
  stations: [
    { id: 'mono-mgm-grand', name: 'MGM Grand', osm: 'w1557762828' },
    { id: 'mono-horseshoe-paris', name: 'Horseshoe/Paris', osm: 'w1243659189' },
    { id: 'mono-flamingo-caesars', name: 'Flamingo/Caesars Palace', osm: 'w395437079' },
    { id: 'mono-harrahs-linq', name: "Harrah's/The LINQ", osm: 'w395437078' },
    { id: 'mono-lvcc', name: 'Boingo Station at LVCC', osm: 'r19589022' },
    { id: 'mono-westgate', name: 'Westgate', osm: 'w134689730' },
    { id: 'mono-sahara', name: 'SAHARA Las Vegas', osm: 'w134684475' },
  ],
};

// ---------------------------------------------------------------------------
// Overpass
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const cacheDir = args.includes('--cache') ? path.resolve(args[args.indexOf('--cache') + 1]) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(name, query) {
  if (cacheDir) {
    const f = path.join(cacheDir, `${name}.json`);
    if (fs.existsSync(f)) {
      console.log(`[overpass] ${name}: using cache ${path.relative(REPO, f)}`);
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    }
  }
  const attempts = [OVERPASS[0], OVERPASS[0], OVERPASS[1], OVERPASS[0]];
  let lastErr;
  for (let i = 0; i < attempts.length; i++) {
    const url = attempts[i];
    try {
      console.log(`[overpass] ${name}: POST ${url}`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(240_000),
      });
      const text = await res.text();
      if (!res.ok || !text.trimStart().startsWith('{')) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200).replace(/\s+/g, ' ')}`);
      const json = JSON.parse(text);
      if (json.remark && /error|timeout/i.test(json.remark)) throw new Error(`Overpass remark: ${json.remark}`);
      if (cacheDir) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(path.join(cacheDir, `${name}.json`), text);
      }
      return json;
    } catch (err) {
      lastErr = err;
      console.warn(`[overpass] ${name}: attempt ${i + 1} failed: ${err.message}`);
      await sleep(15_000 * (i + 1));
    }
  }
  throw lastErr;
}

const splitRef = (ref) => ({ type: { n: 'node', w: 'way', r: 'relation' }[ref[0]], id: Number(ref.slice(1)) });
const osmUrl = (ref) => { const { type, id } = splitRef(ref); return `https://www.openstreetmap.org/${type}/${id}`; };
const osmProv = (ref, note) => ({ source: 'osm', sourceUrl: osmUrl(ref), asOf: AS_OF, ...(note ? { note } : {}) });

function campusQuery() {
  const refs = new Set();
  for (const p of PROPERTIES) {
    for (const r of [...p.parts, ...(p.exclude ?? []), p.primary]) refs.add(r);
    if (p.hub.centroidOf) refs.add(p.hub.centroidOf);
    if (p.hub.node) refs.add(`n${p.hub.node}`);
  }
  for (const pl of PLACES) refs.add(pl.from);
  const ids = (t) => [...refs].filter((r) => r[0] === t).map((r) => r.slice(1)).sort();
  return `[out:json][timeout:180];
way(id:${ids('w').join(',')});
out body geom;
relation(id:${ids('r').join(',')});
out body geom;
node(id:${ids('n').join(',')});
out body;`;
}

function transitQuery() {
  const st = MONORAIL.stations.map((s) => s.osm);
  const ids = (t) => st.filter((r) => r[0] === t).map((r) => r.slice(1));
  return `[out:json][timeout:180];
relation(id:${MONORAIL.line.relation})->.routes;
.routes out body geom;
node(r.routes);
out body;
way(r.routes)["public_transport"="platform"];
out tags center;
way(id:${ids('w').join(',')});
out body geom;
relation(id:${ids('r').join(',')});
out body geom;`;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;
const round6 = (v) => Math.round(v * 1e6) / 1e6;

function makeProjection(lon0, lat0) {
  const kx = Math.cos(lat0 * RAD) * EARTH_R * RAD;
  const ky = EARTH_R * RAD;
  return { fwd: ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky], inv: ([x, y]) => [lon0 + x / kx, lat0 + y / ky] };
}

function distM([lon1, lat1], [lon2, lat2]) {
  const k = Math.cos(((lat1 + lat2) / 2) * RAD);
  return Math.hypot((lon2 - lon1) * k, lat2 - lat1) * RAD * EARTH_R;
}

function ringArea(r) {
  let a = 0;
  for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return a / 2;
}

function pointInRing([x, y], r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const polygonsOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);

function pointInGeom(p, g) {
  return polygonsOf(g).some((poly) => pointInRing(p, poly[0]) && !poly.slice(1).some((h) => pointInRing(p, h)));
}

/** Metres from p to the nearest edge of g (0 if inside). */
function distToGeom(p, g) {
  if (pointInGeom(p, g)) return 0;
  const proj = makeProjection(p[0], p[1]);
  let best = Infinity;
  for (const poly of polygonsOf(g)) {
    for (const ring of poly) {
      const r = ring.map(proj.fwd);
      for (let i = 0; i < r.length - 1; i++) {
        const [ax, ay] = r[i], [bx, by] = r[i + 1];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return best;
}

/** Interior point of a set of outer rings: area centroid if inside, else the middle of the widest scanline span. */
function interiorPoint(rings) {
  const all = rings.flat();
  const proj = makeProjection(all.reduce((a, p) => a + p[0], 0) / all.length, all.reduce((a, p) => a + p[1], 0) / all.length);
  const rs = rings.map((r) => r.map(proj.fwd));
  let A = 0, cx = 0, cy = 0;
  for (const r of rs) {
    for (let i = 0; i < r.length - 1; i++) {
      const f = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
      A += f; cx += (r[i][0] + r[i + 1][0]) * f; cy += (r[i][1] + r[i + 1][1]) * f;
    }
  }
  let c = [cx / (3 * A), cy / (3 * A)];
  const inside = (pt) => rs.filter((r) => pointInRing(pt, r)).length % 2 === 1;
  if (!inside(c)) {
    const xs = [];
    for (const r of rs) for (let i = 0; i < r.length - 1; i++) {
      const [ax, ay] = r[i], [bx, by] = r[i + 1];
      if ((ay > c[1]) !== (by > c[1])) xs.push(ax + ((c[1] - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    let bestW = -1;
    for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > bestW) { bestW = xs[k + 1] - xs[k]; c = [(xs[k] + xs[k + 1]) / 2, c[1]]; }
  }
  const [lon, lat] = proj.inv(c);
  return [round6(lon), round6(lat)];
}

/** Douglas-Peucker on an open polyline (planar coordinates). */
function dp(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let maxD = -1, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tol) { keep[maxI] = 1; stack.push([a, maxI], [maxI, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function dpRing(ring, tol) {
  const pts = ring.slice(0, -1);
  if (pts.length < 4) return ring;
  let far = 0, fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const a = dp(pts.slice(0, far + 1), tol);
  const b = dp([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b];
}

/** Simplify a lon/lat polyline with DP at `tol` metres and round to 6 decimals. */
function simplifyLine(coords, tol) {
  const proj = makeProjection(coords[0][0], coords[0][1]);
  return dp(coords.map(proj.fwd), tol).map(proj.inv).map(([x, y]) => [round6(x), round6(y)]);
}

function rasterize(rings, grid, { x0, y0, cell, nx, ny }) {
  const edges = [];
  for (const r of rings) for (let i = 0; i < r.length - 1; i++) {
    const [ax, ay] = r[i], [bx, by] = r[i + 1];
    if (ay !== by) edges.push(ay < by ? [ax, ay, bx, by] : [bx, by, ax, ay]);
  }
  for (let j = 0; j < ny; j++) {
    const yc = y0 + (j + 0.5) * cell;
    const xs = [];
    for (const [ax, ay, bx, by] of edges) if (yc >= ay && yc < by) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - x0) / cell - 0.5));
      const i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / cell - 0.5));
      for (let i = i0; i <= i1; i++) grid[j * nx + i] = 1;
    }
  }
}

function morph(grid, nx, ny, r, dilate) {
  const offs = [];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 0.5) offs.push([dx, dy]);
  const out = new Uint8Array(grid.length);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = dilate ? 0 : 1;
    for (const [dx, dy] of offs) {
      const ii = i + dx, jj = j + dy;
      const s = ii < 0 || jj < 0 || ii >= nx || jj >= ny ? 0 : grid[jj * nx + ii];
      if (dilate ? s : !s) { v = dilate ? 1 : 0; break; }
    }
    out[j * nx + i] = v;
  }
  return out;
}

/** Boundary rings of filled cells, filled side on the left (outer rings CCW, holes CW). */
function traceContours(grid, nx, ny) {
  const at = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? 0 : grid[j * nx + i]);
  const key = (x, y) => y * (nx + 1) + x;
  const out = new Map();
  const add = (x1, y1, x2, y2) => { const k = key(x1, y1); if (!out.has(k)) out.set(k, []); out.get(k).push([x2, y2]); };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!at(i, j)) continue;
    if (!at(i, j - 1)) add(i, j, i + 1, j);
    if (!at(i + 1, j)) add(i + 1, j, i + 1, j + 1);
    if (!at(i, j + 1)) add(i + 1, j + 1, i, j + 1);
    if (!at(i - 1, j)) add(i, j + 1, i, j);
  }
  const rings = [];
  for (const k0 of [...out.keys()].sort((a, b) => a - b)) {
    while (out.get(k0)?.length) {
      const x0 = k0 % (nx + 1), y0 = Math.floor(k0 / (nx + 1));
      const ring = [[x0, y0]];
      let cx = x0, cy = y0, px = x0, py = y0, first = true;
      for (;;) {
        const l = out.get(key(cx, cy));
        if (!l?.length) break;
        let idx = 0;
        if (l.length > 1 && !first) {
          // saddle vertex: prefer a left turn, then straight, then right
          const dx = cx - px, dy = cy - py;
          const score = ([qx, qy]) => { const c = dx * (qy - cy) - dy * (qx - cx); return c > 0 ? 0 : c === 0 ? 1 : 2; };
          idx = l.map((v, n) => [score(v), n]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0][1];
        }
        const [qx, qy] = l.splice(idx, 1)[0];
        px = cx; py = cy; cx = qx; cy = qy; first = false;
        ring.push([cx, cy]);
        if (cx === x0 && cy === y0) break;
      }
      if (ring.length >= 4) rings.push(ring);
    }
  }
  return rings;
}

/**
 * Footprint = union(include parts) closed by closeR m, opened by openR m, minus exclude parts.
 * Holes are dropped (a property footprint includes its courtyards). Returns Polygon | MultiPolygon.
 */
function unionFootprint(include, exclude, { cell = 1, closeR = 3, openR = 3, tol = 4, minArea = 150 } = {}) {
  const all = include.flat(2);
  const proj = makeProjection(all.reduce((a, p) => a + p[0], 0) / all.length, all.reduce((a, p) => a + p[1], 0) / all.length);
  const inc = include.map((rings) => rings.map((r) => r.map(proj.fwd)));
  const exc = exclude.map((rings) => rings.map((r) => r.map(proj.fwd)));
  const xy = inc.flat(2);
  const pad = closeR + 3 * cell;
  const x0 = Math.min(...xy.map((p) => p[0])) - pad, y0 = Math.min(...xy.map((p) => p[1])) - pad;
  const nx = Math.ceil((Math.max(...xy.map((p) => p[0])) + pad - x0) / cell);
  const ny = Math.ceil((Math.max(...xy.map((p) => p[1])) + pad - y0) / cell);
  const g = { x0, y0, cell, nx, ny };
  let grid = new Uint8Array(nx * ny);
  for (const rings of inc) {
    const tmp = new Uint8Array(nx * ny);
    rasterize(rings, tmp, g); // even-odd per element, so relation inner rings stay holes
    for (let k = 0; k < tmp.length; k++) grid[k] |= tmp[k];
  }
  const rc = Math.round(closeR / cell), ro = Math.round(openR / cell);
  if (rc > 0) grid = morph(morph(grid, nx, ny, rc, true), nx, ny, rc, false);
  if (ro > 0) grid = morph(morph(grid, nx, ny, ro, false), nx, ny, ro, true);
  for (const rings of exc) {
    const tmp = new Uint8Array(nx * ny);
    rasterize(rings, tmp, g);
    for (let k = 0; k < tmp.length; k++) if (tmp[k]) grid[k] = 0;
  }
  const polys = traceContours(grid, nx, ny)
    .map((ring) => ring.map(([i, j]) => [x0 + i * cell, y0 + j * cell]))
    .filter((ring) => ringArea(ring) >= minArea) // outer rings only (holes have negative area)
    .sort((a, b) => ringArea(b) - ringArea(a))
    .map((ring) => dpRing(ring, tol))
    .filter((ring) => ring.length >= 4 && ringArea(ring) > 0)
    .map((ring) => [ring.map((p) => proj.inv(p)).map(([lon, lat]) => [round6(lon), round6(lat)])]);
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
}

/** Join way geometries (arrays of [lon,lat]) into closed rings by matching end points. */
function assembleRings(ways) {
  const eq = (a, b) => a[0] === b[0] && a[1] === b[1];
  const pending = ways.map((w) => w.slice());
  const rings = [];
  while (pending.length) {
    let cur = pending.shift();
    let guard = 0;
    while (!eq(cur[0], cur[cur.length - 1]) && guard++ < 1000) {
      const i = pending.findIndex((w) => eq(w[0], cur[cur.length - 1]) || eq(w[w.length - 1], cur[cur.length - 1]));
      if (i < 0) break;
      const w = pending.splice(i, 1)[0];
      cur = cur.concat((eq(w[0], cur[cur.length - 1]) ? w : w.slice().reverse()).slice(1));
    }
    if (eq(cur[0], cur[cur.length - 1]) && cur.length >= 4) rings.push(cur);
  }
  return rings;
}

/** Chain ordered route ways into polylines (a gap starts a new segment). */
function stitch(ways) {
  const eq = (a, b) => a[0] === b[0] && a[1] === b[1];
  const segs = [];
  let cur = null;
  let fresh = false; // cur is a single way whose direction is not known yet
  for (const w of ways) {
    if (!cur) { cur = w.slice(); fresh = true; continue; }
    if (fresh && !eq(w[0], cur[cur.length - 1]) && !eq(w[w.length - 1], cur[cur.length - 1]) && (eq(w[0], cur[0]) || eq(w[w.length - 1], cur[0]))) cur.reverse();
    const end = cur[cur.length - 1];
    if (eq(w[0], end)) cur.push(...w.slice(1));
    else if (eq(w[w.length - 1], end)) cur.push(...w.slice().reverse().slice(1));
    else { segs.push(cur); cur = w.slice(); fresh = true; continue; }
    fresh = false;
  }
  if (cur) segs.push(cur);
  return segs;
}

/** Keep the first run of a polyline that lies between two latitudes (interpolating the cut points). */
function clipByLat(line, lo, hi) {
  const inRange = (p) => p[1] >= lo && p[1] <= hi;
  const cut = (a, b, lat) => [a[0] + ((lat - a[1]) / (b[1] - a[1])) * (b[0] - a[0]), lat];
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const p = line[i];
    if (inRange(p)) {
      if (!out.length && i > 0) out.push(cut(line[i - 1], p, line[i - 1][1] < lo ? lo : hi));
      out.push(p);
    } else if (out.length) {
      out.push(cut(line[i - 1], p, p[1] > hi ? hi : lo));
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

function indexElements(json) {
  const m = new Map();
  for (const e of json.elements) {
    const k = e.type[0] + e.id;
    // keep the richest copy (geometry beats tags-only)
    if (!m.has(k) || (e.geometry || e.members || e.lat) && !(m.get(k).geometry || m.get(k).members)) m.set(k, e);
  }
  return m;
}

function outerRingsOf(el) {
  if (!el) throw new Error('missing OSM element');
  if (el.type === 'way') return [el.geometry.map((p) => [p.lon, p.lat])];
  if (el.type === 'relation') {
    const ways = (role) => el.members.filter((m) => m.type === 'way' && m.geometry && m.role === role).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
    return assembleRings(ways('outer'));
  }
  throw new Error(`no rings for ${el.type}/${el.id}`);
}

function allRingsOf(el) {
  if (el.type === 'way') return outerRingsOf(el);
  const ways = el.members.filter((m) => m.type === 'way' && m.geometry && (m.role === 'outer' || m.role === 'inner')).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
  return assembleRings(ways);
}

function pointOf(el) {
  if (el.type === 'node') return [round6(el.lon), round6(el.lat)];
  return interiorPoint(outerRingsOf(el));
}

function get(idx, ref) {
  const { type, id } = splitRef(ref);
  const el = idx.get(type[0] + id);
  if (!el) throw new Error(`OSM ${type}/${id} not returned by Overpass (deleted or changed?)`);
  return el;
}

function buildCampus(idx) {
  const features = [];
  const footprints = {};
  for (const p of PROPERTIES) {
    const geom = unionFootprint(
      p.parts.map((r) => allRingsOf(get(idx, r))),
      (p.exclude ?? []).map((r) => allRingsOf(get(idx, r))),
      { closeR: p.closeR ?? 3 },
    );
    footprints[p.id] = geom;
    const hub = p.hub.node ? pointOf(get(idx, `n${p.hub.node}`)) : pointOf(get(idx, p.hub.centroidOf));
    const partsList = p.parts.map((r) => `${splitRef(r).type}/${splitRef(r).id}`).join(', ');
    const footprintNote = p.footprintNote ?? `footprint: union of OSM ${partsList}${p.exclude ? ` minus ${p.exclude.map((r) => `${splitRef(r).type}/${splitRef(r).id}`).join(', ')}` : ''}`;
    const hubRef = p.hub.node ? ` (OSM node/${p.hub.node})` : '';
    features.push({
      type: 'Feature',
      geometry: geom,
      properties: {
        kind: 'property',
        id: p.id,
        name: p.name,
        aliases: p.aliases,
        officialNumber: p.officialNumber,
        role: p.role,
        shuttleStop: p.shuttleStop,
        hub,
        mealArea: '',
        provenance: osmProv(p.primary, `${footprintNote}, simplified to ~4 m; ${p.hub.note}${hubRef}.`),
      },
    });
  }
  return { features, footprints };
}

function buildMonorail(idx, footprints, campusFeatures) {
  const rel = get(idx, `r${MONORAIL.line.relation}`);
  const ways = rel.members.filter((m) => m.type === 'way' && m.role === '' && m.geometry).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
  const segs = stitch(ways).map((s) => simplifyLine(s, 3));
  const lineGeom = segs.length === 1 ? { type: 'LineString', coordinates: segs[0] } : { type: 'MultiLineString', coordinates: segs };
  const features = [{
    type: 'Feature',
    geometry: lineGeom,
    properties: {
      kind: 'line', id: MONORAIL.line.id, mode: 'monorail', name: MONORAIL.line.name, color: MONORAIL.line.color,
      provenance: osmProv(`r${MONORAIL.line.relation}`, `Track geometry of the northbound OSM route relation (MGM Grand to SAHARA), simplified to ~3 m. Color is our default; the OSM route carries colour=${rel.tags.colour ?? 'n/a'}.`),
    },
  }];
  const stations = MONORAIL.stations.map((s, i) => ({ ...s, sequence: i + 1, point: pointOf(get(idx, s.osm)), osmName: get(idx, s.osm).tags?.name }));
  // nearest station per property (station -> footprint edge, x detour)
  const nearest = {};
  for (const [pid, g] of Object.entries(footprints)) {
    let best = null;
    for (const s of stations) {
      const walk = distToGeom(s.point, g) * WALK_DETOUR;
      if (walk <= MONORAIL_MAX_WALK_M && (!best || walk < best.walk)) best = { id: s.id, walk };
    }
    if (best) nearest[pid] = best.id;
  }
  const replay = campusFeatures.find((f) => f.properties.id === 'replay-grounds');
  const replayStation = replay && stations.slice().sort((a, b) => distM(a.point, replay.geometry.coordinates) - distM(b.point, replay.geometry.coordinates))[0];
  for (const s of stations) {
    const serves = Object.entries(footprints)
      .map(([pid, g]) => [pid, distToGeom(s.point, g) * WALK_DETOUR])
      .filter(([pid, w]) => w <= MONORAIL_SERVES_WALK_M || nearest[pid] === s.id)
      .sort((a, b) => a[1] - b[1])
      .map(([pid]) => pid);
    let note = `Station position: centre of the OSM station building ("${s.osmName}"). servesPropertyIds: campus properties for which this is the nearest station within ~${MONORAIL_MAX_WALK_M} m on foot, plus any within ~${MONORAIL_SERVES_WALK_M} m (straight line to the footprint x ${WALK_DETOUR}).`;
    if (replayStation === s) {
      const d = distM(s.point, replay.geometry.coordinates);
      note += ` Nearest station to Allegiant Stadium (re:Play, place replay-grounds): ~${Math.round(d / 10) * 10} m in a straight line to the grounds' centre, ~${Math.round((d * WALK_DETOUR) / 50) * 50} m on foot.`;
    }
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: s.point },
      properties: {
        kind: 'stop', id: s.id, lineId: MONORAIL.line.id, mode: 'monorail', name: s.name, servesPropertyIds: serves, sequence: s.sequence,
        provenance: osmProv(s.osm, note),
      },
    });
  }
  return { features, nearest };
}

function buildPlaces(idx) {
  return PLACES.map((pl) => {
    const el = get(idx, pl.from);
    const osmName = el.tags?.name;
    const provNote = [
      el.type === 'node' ? 'point: OSM node' : `point: interior point of OSM ${el.type}/${el.id}`,
      osmName && osmName !== pl.name ? (pl.osmNameNote ?? `OSM name "${osmName}"`) : null,
    ].filter(Boolean).join('; ');
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: pointOf(el) },
      properties: {
        kind: 'place', id: pl.id, name: pl.name, category: pl.category,
        ...(pl.propertyId ? { propertyId: pl.propertyId } : {}),
        ...(pl.note ? { note: pl.note } : {}),
        provenance: osmProv(pl.from, provNote + '.'),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Output + validation
// ---------------------------------------------------------------------------

function stringify(obj) {
  // 2-space JSON, with each [lng, lat] pair kept on one line
  return JSON.stringify(obj, null, 2).replace(/\[\s+(-?\d+(?:\.\d+)?(?:e-?\d+)?),\s+(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s+\]/g, '[$1, $2]') + '\n';
}

function write(rel, obj) {
  const f = path.join(REPO, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, stringify(obj));
  console.log(`wrote ${rel} (${fs.statSync(f).size} bytes)`);
}

function coordsOf(g) {
  if (g.type === 'Point') return [g.coordinates];
  if (g.type === 'LineString') return g.coordinates;
  if (g.type === 'MultiLineString' || g.type === 'Polygon') return g.coordinates.flat();
  if (g.type === 'MultiPolygon') return g.coordinates.flat(2);
  throw new Error(`unexpected geometry ${g.type}`);
}

export function validate() {
  const files = ['data/campus.geo.json', 'data/transit/monorail.geo.json'];
  const problems = [];
  const check = (ok, msg) => { if (!ok) problems.push(msg); };
  const [campus, monorail] = files.map((f) => JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8')));
  for (const [name, fc] of [['campus', campus], ['monorail', monorail]]) {
    check(fc.type === 'FeatureCollection', `${name}: not a FeatureCollection`);
    check(fc.metadata?.attribution === ATTRIBUTION && fc.metadata?.asOf === AS_OF && typeof fc.metadata?.description === 'string', `${name}: metadata`);
    for (const f of fc.features) {
      for (const [lng, lat] of coordsOf(f.geometry)) {
        check(lng >= BBOX.minLng && lng <= BBOX.maxLng && lat >= BBOX.minLat && lat <= BBOX.maxLat, `${name}/${f.properties.id}: coordinate out of bbox ${lng},${lat}`);
      }
      const p = f.properties.provenance;
      check(p && p.source === 'osm' && /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/\d+$/.test(p.sourceUrl) && p.asOf === AS_OF, `${name}/${f.properties.id}: provenance`);
    }
  }
  const props = campus.features.filter((f) => f.properties.kind === 'property');
  const expected = PROPERTIES.map((p) => p.id);
  for (const id of expected) check(props.filter((f) => f.properties.id === id).length === 1, `campus: property ${id} must appear exactly once`);
  check(props.length === 20, `campus: expected 20 properties, got ${props.length}`);
  const nums = props.map((f) => f.properties.officialNumber).sort((a, b) => a - b);
  check(nums.join() === Array.from({ length: 20 }, (_, i) => i + 1).join(), `campus: officialNumber must be 1..20 without gaps (${nums.join()})`);
  const stationIds = new Set(monorail.features.filter((f) => f.properties.kind === 'stop').map((f) => f.properties.id));
  const allIds = new Set(campus.features.map((f) => f.properties.id));
  check(allIds.size === campus.features.length, 'campus: duplicate feature ids');
  const hubRows = [];
  for (const f of props) {
    const pr = f.properties;
    check(['Polygon', 'MultiPolygon'].includes(f.geometry.type), `${pr.id}: geometry type`);
    const d = distToGeom(pr.hub, f.geometry);
    hubRows.push([pr.officialNumber, pr.id, d]);
    check(d <= 50, `${pr.id}: hub is ${d.toFixed(1)} m from its footprint`);
    check(pr.mealArea === '' && Array.isArray(pr.aliases) && typeof pr.shuttleStop === 'boolean', `${pr.id}: fields`);
    check(pr.shuttleStop === (pr.role !== 'hotel'), `${pr.id}: shuttleStop/role mismatch`);
    if (pr.nearestMonorailStationId) check(stationIds.has(pr.nearestMonorailStationId), `${pr.id}: unknown station ${pr.nearestMonorailStationId}`);
    for (const ring of polygonsOf(f.geometry).flat()) check(ring.length >= 4 && ring[0].join() === ring[ring.length - 1].join(), `${pr.id}: ring not closed`);
    for (const poly of polygonsOf(f.geometry)) check(ringArea(poly[0]) > 0, `${pr.id}: exterior ring must be counter-clockwise (RFC 7946)`);
  }
  for (const f of campus.features.filter((x) => x.properties.kind === 'place')) {
    if (f.properties.propertyId) check(expected.includes(f.properties.propertyId), `${f.properties.id}: unknown propertyId`);
  }
  const mstops = monorail.features.filter((f) => f.properties.kind === 'stop').sort((a, b) => a.properties.sequence - b.properties.sequence);
  check(mstops.map((f) => f.properties.sequence).join() === '1,2,3,4,5,6,7', 'monorail: sequence must be 1..7');
  for (let i = 1; i < mstops.length; i++) check(mstops[i].geometry.coordinates[1] > mstops[i - 1].geometry.coordinates[1], `monorail: ${mstops[i].properties.id} is not north of ${mstops[i - 1].properties.id}`);
  for (const fc of [monorail]) {
    const line = fc.features.filter((f) => f.properties.kind === 'line');
    check(line.length === 1, 'transit: exactly one line feature');
    for (const s of fc.features.filter((f) => f.properties.kind === 'stop')) {
      check(s.properties.lineId === line[0].properties.id, `${s.properties.id}: lineId`);
      for (const pid of s.properties.servesPropertyIds) check(expected.includes(pid), `${s.properties.id}: unknown property ${pid}`);
    }
  }

  console.log('\nValidation');
  console.log(`  properties: ${props.length}, ids unique and complete: ${expected.every((id) => props.filter((f) => f.properties.id === id).length === 1)}`);
  console.log(`  officialNumber: ${nums[0]}..${nums[nums.length - 1]}, no gaps: ${nums.every((n, i) => n === i + 1)}`);
  console.log('  hub distance to footprint (m):');
  for (const [n, id, d] of hubRows.sort((a, b) => a[0] - b[0])) console.log(`    ${String(n).padStart(2)} ${id.padEnd(18)} ${d.toFixed(1)}`);
  console.log(`  monorail stops south->north: ${mstops.map((f) => `${f.properties.sequence}:${f.properties.id}@${f.geometry.coordinates[1]}`).join('  ')}`);
  console.log('  file sizes:');
  let total = 0;
  for (const f of files) { const s = fs.statSync(path.join(REPO, f)).size; total += s; console.log(`    ${f.padEnd(34)} ${(s / 1024).toFixed(1)} KB`); }
  console.log(`    ${'total'.padEnd(34)} ${(total / 1024).toFixed(1)} KB`);
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
  } else console.log('  all checks passed');
}

async function main() {
  const campusJson = await overpass('campus', campusQuery());
  await sleep(cacheDir ? 0 : 2000);
  const transitJson = await overpass('transit', transitQuery());
  const campusIdx = indexElements(campusJson);
  const transitIdx = indexElements(transitJson);

  const { features: propFeatures, footprints } = buildCampus(campusIdx);
  const placeFeatures = buildPlaces(campusIdx);
  const { features: monorailFeatures, nearest } = buildMonorail(transitIdx, footprints, placeFeatures);

  // attach nearestMonorailStationId (key order: after hub, as in the type)
  for (const f of propFeatures) {
    const pr = f.properties;
    const st = nearest[pr.id];
    f.properties = {
      kind: pr.kind, id: pr.id, name: pr.name, aliases: pr.aliases, officialNumber: pr.officialNumber, role: pr.role,
      shuttleStop: pr.shuttleStop, hub: pr.hub, ...(st ? { nearestMonorailStationId: st } : {}), mealArea: pr.mealArea, provenance: pr.provenance,
    };
  }
  const meta = (description) => ({ attribution: ATTRIBUTION, asOf: AS_OF, description });
  write('data/campus.geo.json', {
    type: 'FeatureCollection',
    metadata: meta('auto:Invent campus layer: official re:Invent 2026 campus properties (numbering from the official campus map) with OSM footprints, routing hubs and related places.'),
    features: [...propFeatures, ...placeFeatures],
  });
  write('data/transit/monorail.geo.json', {
    type: 'FeatureCollection',
    metadata: meta(`auto:Invent transit layer: the Las Vegas Monorail line and its seven stations (sequence runs south to north) from OSM. servesPropertyIds lists the campus properties each station reasonably serves on foot.`),
    features: monorailFeatures,
  });
  validate();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
