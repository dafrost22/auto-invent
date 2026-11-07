import { describe, expect, it } from 'vitest';
import type { LngLat, PathsData } from '../src/data-types';
import { legPath, sliceLine } from '../src/route-geometry';
import { zonedToEpoch } from '../src/time';
import { defaultTravelPrefs, planLeg } from '../src/travel';
import { buildWorld } from '../src/world';
import { testCampus, testMonorail, testWorld } from './helpers';
import logisticsJson from '../../../data/logistics-2026.json';
import formatsJson from '../../../data/formats.json';
import type { FormatInfo, Logistics } from '../src/data-types';

const at = zonedToEpoch('2026-11-30', '10:00', 'America/Los_Angeles');

describe('legPath', () => {
  it('draws a monorail trip as walk, ride, walk, in the direction of travel', () => {
    const w = testWorld();
    const leg = planLeg(w, 'mgm-grand', 'venetian', at, { ...defaultTravelPrefs(), preferModes: ['monorail'] });
    expect(leg.mode).toBe('monorail');
    expect(leg.via).toEqual(['mono-mgm-grand', 'mono-harrahs-linq']);
    const parts = legPath(w, leg);
    expect(parts.map((p) => p.mode)).toEqual(['walk', 'monorail', 'walk']);
    expect(parts[0]!.coordinates[0]).toEqual(w.places.get('mgm-grand')!.point);
    expect(parts[1]!.coordinates[0]).toEqual(w.monorailStations.find((s) => s.id === 'mono-mgm-grand')!.point);
    expect(parts[2]!.coordinates.at(-1)).toEqual(w.places.get('venetian')!.point);
  });

  it('follows a routed walking path, turned around when you walk it the other way', () => {
    const base = testWorld();
    const h = base.places.get('harrahs')!.point;
    const v = base.places.get('venetian')!.point;
    const bend: LngLat = [-115.17, 36.121];
    const paths: PathsData = { metadata: {}, walk: { 'harrahs|venetian': { km: 0.4, coordinates: [h, bend, v] } }, drive: {} };
    const w = buildWorld({ campus: testCampus(), monorail: testMonorail(), logistics: logisticsJson as unknown as Logistics, formats: formatsJson as FormatInfo[], paths });
    const leg = planLeg(w, 'venetian', 'harrahs', at, defaultTravelPrefs());
    expect(leg.mode).toBe('walk');
    const [part] = legPath(w, leg);
    expect(part!.routed).toBe(true);
    expect(part!.coordinates).toEqual([v, bend, h]);
    // The planner times the walk by the routed length, not the straight line.
    expect(leg.walkKm).toBe(0.4);
  });

  it('slices a line between two points, in order', () => {
    const line: LngLat[] = [[0, 0], [0, 1], [0, 2], [0, 3]];
    // Stations sit on the line between vertices: the ride starts and stops there, no overshoot.
    expect(sliceLine(line, [0, 2.9], [0, 0.9])).toEqual([[0, 2.9], [0, 2], [0, 1], [0, 0.9]]);
    expect(sliceLine(line, [0.0001, 0.5], [0, 1.5])).toEqual([[0.0001, 0.5], [0, 0.5], [0, 1], [0, 1.5]]);
  });

  it('draws an indoor connection direct when the street route goes around the resorts', () => {
    const base = testWorld();
    const wy = base.places.get('wynn')!.point;
    const en = base.places.get('encore')!.point;
    const around: PathsData = { metadata: {}, walk: { 'encore|wynn': { km: 1.6, coordinates: [en, [-115.16, 36.13], wy] } }, drive: {} };
    const w = buildWorld({ campus: testCampus(), monorail: testMonorail(), logistics: logisticsJson as unknown as Logistics, formats: formatsJson as FormatInfo[], paths: around });
    const leg = planLeg(w, 'wynn', 'encore', at, defaultTravelPrefs());
    expect(leg.minutes).toBe(7);
    const [part] = legPath(w, leg);
    expect(part!.indoor).toBe(true);
    expect(part!.coordinates).toEqual([wy, en]);
  });
});
