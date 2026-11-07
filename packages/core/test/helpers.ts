import type { Session } from '../src/api/types';
import type { CampusCollection, FormatInfo, Logistics, PathsData, TransitCollection, LngLat, PropertyRole } from '../src/data-types';
import { buildWorld, type World } from '../src/world';
import logisticsJson from '../../../data/logistics-2026.json';
import formatsJson from '../../../data/formats.json';
import campusJson from '../../../data/campus.geo.json';
import monorailJson from '../../../data/transit/monorail.geo.json';
import pathsJson from '../../../data/paths.json';

const prov = { source: 'assumption' as const, asOf: '2026-09-29' };

/** A small, approximate campus for tests: coordinates are rough but relative positions are right. */
const PROPS: Array<[string, string, number, PropertyRole, LngLat, string?]> = [
  ['encore', 'Encore', 1, 'venue-hotel', [-115.164, 36.129]],
  ['wynn', 'Wynn', 2, 'venue-hotel', [-115.1652, 36.1265]],
  ['venetian', 'The Venetian', 3, 'venue-hotel', [-115.1686, 36.1215], 'mono-harrahs-linq'],
  ['caesars-forum', 'Caesars Forum', 4, 'venue', [-115.1664, 36.118], 'mono-harrahs-linq'],
  ['caesars-palace', 'Caesars Palace', 5, 'venue-hotel', [-115.1747, 36.1162], 'mono-flamingo-caesars'],
  ['mgm-grand', 'MGM Grand', 6, 'venue-hotel', [-115.168, 36.1025], 'mono-mgm-grand'],
  ['harrahs', "Harrah's", 9, 'hotel', [-115.1709, 36.1194], 'mono-harrahs-linq'],
  ['park-mgm', 'Park MGM', 19, 'hotel', [-115.1768, 36.1025]],
];

export function testCampus(): CampusCollection {
  return {
    type: 'FeatureCollection',
    metadata: { attribution: 'test', asOf: '2026-09-29', description: 'test campus' },
    features: [
      ...PROPS.map(([id, name, n, role, hub, station]) => ({
        type: 'Feature' as const,
        geometry: { type: 'Polygon' as const, coordinates: [[hub, [hub[0] + 0.001, hub[1]], [hub[0], hub[1] + 0.001], hub]] },
        properties: {
          kind: 'property' as const,
          id,
          name,
          aliases: [name],
          officialNumber: n,
          role,
          shuttleStop: role !== 'hotel',
          hub,
          ...(station ? { nearestMonorailStationId: station } : {}),
          mealArea: '',
          provenance: prov,
        },
      })),
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-115.1522, 36.0801] },
        properties: { kind: 'place', id: 'las-t1', name: 'LAS Terminal 1', category: 'airport', provenance: prov },
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-115.1605, 36.144] },
        properties: { kind: 'place', id: 'replay-grounds', name: 'Allegiant Stadium', category: 'event-grounds', provenance: prov },
      },
    ],
  } as CampusCollection;
}

export function testMonorail(): TransitCollection {
  const stations: Array<[string, string, LngLat]> = [
    ['mono-mgm-grand', 'MGM Grand', [-115.165, 36.103]],
    ['mono-horseshoe-paris', 'Horseshoe/Paris', [-115.1686, 36.1135]],
    ['mono-flamingo-caesars', 'Flamingo/Caesars Palace', [-115.169, 36.116]],
    ['mono-harrahs-linq', "Harrah's/The LINQ", [-115.168, 36.1195]],
    ['mono-lvcc', 'LVCC', [-115.153, 36.131]],
    ['mono-westgate', 'Westgate', [-115.154, 36.136]],
    ['mono-sahara', 'SAHARA', [-115.158, 36.142]],
  ];
  return {
    type: 'FeatureCollection',
    metadata: { attribution: 'test', asOf: '2026-09-29', description: 'test monorail' },
    features: stations.map(([id, name, p], i) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: p },
      properties: { kind: 'stop' as const, id, lineId: 'lv-monorail', mode: 'monorail' as const, name, servesPropertyIds: [], sequence: i + 1, provenance: prov },
    })),
  } as TransitCollection;
}

export function testWorld(): World {
  return buildWorld({
    campus: testCampus(),
    monorail: testMonorail(),
    logistics: logisticsJson as unknown as Logistics,
    formats: formatsJson as FormatInfo[],
  });
}

let n = 0;
export function session(p: {
  id?: string;
  code?: string;
  title?: string;
  date?: string;
  time: string;
  length?: number;
  venue: string;
  type?: string;
  level?: string;
  services?: string[];
  topics?: string[];
  areas?: string[];
  seat?: Session['seatAvailability'];
}): Session {
  n++;
  const id = p.id ?? `S${n}`;
  return {
    sessionId: id,
    abbreviation: p.code ?? id,
    title: p.title ?? `Session ${id}`,
    type: p.type ?? 'Breakout session',
    level: p.level ?? '300 – Advanced',
    venue: p.venue,
    room: 'Room 1',
    isReservable: true,
    seatAvailability: p.seat ?? 'available',
    sessionTime: { date: p.date ?? '2026-11-30', time: p.time, length: String(p.length ?? 60), timezone: 'America/Los_Angeles' },
    services: p.services ?? ['AWS Lambda'],
    topics: p.topics ?? ['Serverless Compute'],
    areasOfInterest: p.areas ?? [],
    roles: ['Developer / Engineer'],
  };
}

/** The committed campus, transit and logistics data, for checks that depend on real distances. */
export function realWorld(): World {
  return buildWorld({
    campus: campusJson as unknown as CampusCollection,
    monorail: monorailJson as unknown as TransitCollection,
    logistics: logisticsJson as unknown as Logistics,
    formats: formatsJson as FormatInfo[],
    paths: pathsJson as unknown as PathsData,
  });
}

/** The test campus with no monorail at all, so only walking, shuttles and cabs connect places. */
export function noMonorailWorld(): World {
  return buildWorld({
    campus: testCampus(),
    monorail: { ...testMonorail(), features: [] },
    logistics: logisticsJson as unknown as Logistics,
    formats: formatsJson as FormatInfo[],
  });
}
