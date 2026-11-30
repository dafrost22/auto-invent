import {
  buildWorld,
  type CampusCollection,
  type FormatInfo,
  type Logistics,
  type PathsData,
  type TransitCollection,
  type World,
} from '@auto-invent/core';
import campusJson from '../../../../data/campus.geo.json';
import monorailJson from '../../../../data/transit/monorail.geo.json';
import logisticsJson from '../../../../data/logistics-2026.json';
import formatsJson from '../../../../data/formats.json';
// Real walking and driving paths (OpenStreetMap), so walks are timed and drawn along sidewalks and footbridges.
import pathsJson from '../../../../data/paths.json';

export const campus = campusJson as unknown as CampusCollection;
export const monorail = monorailJson as unknown as TransitCollection;
export const baseLogistics = logisticsJson as unknown as Logistics;
export const formats = formatsJson as unknown as FormatInfo[];
export const paths = pathsJson as unknown as PathsData;

/**
 * Fingerprint of the bundled logistics data (campus, transit, program, paths). A saved week
 * records the one it was planned with, so a data update (re:Play moving to Allegiant Stadium)
 * replans it instead of drawing an old route to a new place.
 */
export const DATA_VERSION = (() => {
  let h = 0x811c9dc5;
  // Reserved-seat timing is left out: it moves no place and no route, and the views show the right
  // "be seated by" time for a plan of any age. Counting it would replan a week in use on reload.
  for (const part of [campusJson, monorailJson, { ...logisticsJson, reservedSeating: undefined }, formatsJson, pathsJson]) {
    const s = JSON.stringify(part);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h.toString(36);
})();

/**
 * Attendee overrides for logistics facts that aren't official yet (meal times and places,
 * shuttle hours and headway). Overrides win; the UI marks anything not official.
 */
export type LogisticsOverrides = {
  lunchStart?: string;
  lunchEnd?: string;
  breakfastStart?: string;
  breakfastEnd?: string;
  shuttleStart?: string;
  shuttleEnd?: string;
  shuttleHeadwayMin?: number;
  mealAreas?: Record<string, string>;
  /** Amazon Location Service API key for the basemap (from your own AWS account). */
  locationKey?: string;
};

export function applyOverrides(base: Logistics, o: LogisticsOverrides): Logistics {
  const local = { source: 'assumption' as const, asOf: new Date().toISOString().slice(0, 10), note: 'Your local setting' };
  return {
    ...base,
    meals: base.meals.map((m) => {
      if (m.meal === 'lunch' && (o.lunchStart || o.lunchEnd)) return { ...m, start: o.lunchStart ?? m.start, end: o.lunchEnd ?? m.end, provenance: local };
      if (m.meal === 'breakfast' && (o.breakfastStart || o.breakfastEnd))
        return { ...m, start: o.breakfastStart ?? m.start, end: o.breakfastEnd ?? m.end, provenance: local };
      return m;
    }),
    shuttle: {
      ...base.shuttle,
      headwayMin: o.shuttleHeadwayMin ?? base.shuttle.headwayMin,
      windows:
        o.shuttleStart || o.shuttleEnd
          ? base.shuttle.windows.map((w) => ({ ...w, start: o.shuttleStart ?? w.start, end: w.date === '2026-12-04' ? w.end : o.shuttleEnd ?? w.end, provenance: local }))
          : base.shuttle.windows,
    },
  };
}

export function makeWorld(overrides: LogisticsOverrides = {}): World {
  return buildWorld({ campus, monorail, logistics: applyOverrides(baseLogistics, overrides), formats, paths });
}
