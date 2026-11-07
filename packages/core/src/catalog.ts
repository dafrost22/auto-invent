import type { Session, SeatAvailability } from './api/types';
import type { FormatInfo } from './data-types';
import { MIN, zonedToEpoch } from './time';
import { formatInfo, resolveVenue, type World } from './world';

export type SessionTags = {
  topics: string[];
  services: string[];
  roles: string[];
  areasOfInterest: string[];
  industries: string[];
  segments: string[];
  features: string[];
  customerPersonas: string[];
  tracks: string[];
  focusAreas: string[];
};

/** A catalog session with absolute times, a resolved venue and planner flags. */
export type NormSession = {
  id: string;
  code: string;
  /** Code without the repeat suffix (-R, -R1, -R2). */
  baseCode: string;
  /** Sessions with the same content share a group; the planner schedules at most one. */
  groupKey: string;
  title: string;
  abstract: string;
  type: string;
  level: number | null;
  levelLabel: string;
  venueId: string | null;
  venueRaw: string;
  room: string;
  start: number;
  end: number;
  date: string;
  allDay: boolean;
  reservable: boolean;
  seat: SeatAvailability | null;
  /** Belongs to a named program with possibly restricted attendance. */
  restricted: boolean;
  experiences: string[];
  speakers: string[];
  tags: SessionTags;
  format?: FormatInfo;
};

export type Catalog = {
  sessions: NormSession[];
  byId: Map<string, NormSession>;
  groups: Map<string, string[]>;
  days: string[];
  /** Venue strings we couldn't map to a campus property. */
  unmappedVenues: string[];
  /** Sessions without usable times (skipped by the planner). */
  untimed: string[];
};

const REPEAT_SUFFIX = /-R\d*$/i;

export function baseCodeOf(code: string): string {
  return code.replace(REPEAT_SUFFIX, '');
}

/** First segment of a room string, when it names a property rather than a floor. */
export function venueFromRoom(room: string | undefined): string | undefined {
  const first = room?.split('|')[0]?.trim();
  if (!first || /^(level|floor)\b/i.test(first) || /^various locations$/i.test(first)) return undefined;
  // Receptions and side events name their room: "Tableau (located in Wynn)".
  return /\(located in ([^)]+)\)/i.exec(first)?.[1]?.trim() ?? first;
}

/** Catalog lengths are strings, and a few are "0" placeholders: default those by format. */
export function sessionLength(raw: string | undefined, type: string | undefined): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return /lightning/i.test(type ?? '') ? 20 : 60;
}

export function parseLevel(level: string | undefined): number | null {
  const m = level?.match(/(\d{3})/);
  return m ? Number(m[1]) : null;
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function normalizeCatalog(raw: Session[], world: World, eventTz = world.tz): Catalog {
  const sessions: NormSession[] = [];
  const unmapped = new Set<string>();
  const untimed: string[] = [];

  for (const s of raw) {
    const st = s.sessionTime;
    if (!st?.date || !st.time) {
      untimed.push(s.sessionId);
      continue;
    }
    const tz = st.timezone || eventTz;
    const start = zonedToEpoch(st.date, st.time, tz);
    const length = sessionLength(st.length, s.type);
    // The 2026 catalog often leaves `venue` empty but names it first in `room`
    // ("Caesars Palace | Level 1 | …", "Wynn/Encore | Convention Level | …").
    const venueLabel = s.venue || venueFromRoom(s.room);
    const venueId = resolveVenue(world, venueLabel);
    if (venueLabel && !venueId) unmapped.add(venueLabel);
    const code = s.abbreviation ?? s.sessionId;
    const baseCode = baseCodeOf(code);
    const experiences = s.experiences ?? [];
    sessions.push({
      id: s.sessionId,
      code,
      baseCode,
      groupKey: REPEAT_SUFFIX.test(code) ? `code:${baseCode}` : `title:${normTitle(s.title)}`,
      title: s.title,
      abstract: s.abstract ?? '',
      type: s.type ?? 'Session',
      level: parseLevel(s.level),
      levelLabel: s.level ?? '',
      venueId,
      venueRaw: venueLabel ?? '',
      room: s.room ?? '',
      start,
      end: start + length * MIN,
      date: st.date,
      // Very long items (all-day labs, 5h+ bootcamps) are only planned when made a must-see.
      allDay: (s.isAllDaySession ?? false) || length >= 300,
      reservable: s.isReservable ?? false,
      seat: s.seatAvailability ?? null,
      restricted: experiences.length > 0,
      experiences,
      speakers: (s.speakers ?? []).map((x) => x.name ?? '').filter(Boolean),
      tags: {
        topics: s.topics ?? [],
        services: s.services ?? [],
        roles: s.roles ?? [],
        areasOfInterest: s.areasOfInterest ?? [],
        industries: s.industries ?? [],
        segments: s.segments ?? [],
        features: s.features ?? [],
        customerPersonas: s.customerPersonas ?? [],
        tracks: s.tracks ?? [],
        focusAreas: s.focusAreas ?? [],
      },
      ...(formatInfo(world, s.type) ? { format: formatInfo(world, s.type)! } : {}),
    });
  }

  // Coded repeats group by base code; uncoded sessions group by title so identical
  // content is still de-duplicated. Title groups with one member are harmless.
  const groups = new Map<string, string[]>();
  for (const s of sessions) {
    const g = groups.get(s.groupKey) ?? [];
    g.push(s.id);
    groups.set(s.groupKey, g);
  }
  sessions.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));

  return {
    sessions,
    byId: new Map(sessions.map((s) => [s.id, s])),
    groups,
    days: [...new Set(sessions.map((s) => s.date))].sort(),
    unmappedVenues: [...unmapped].sort(),
    untimed,
  };
}

/** Distinct tag values across the catalog, for pickers and keyword extraction. */
export function vocabulary(catalog: Catalog): Record<keyof SessionTags, string[]> {
  const out = {} as Record<keyof SessionTags, Set<string>>;
  for (const s of catalog.sessions) {
    for (const [k, vals] of Object.entries(s.tags) as Array<[keyof SessionTags, string[]]>) {
      const set = (out[k] ??= new Set());
      for (const v of vals) set.add(v);
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].filter(Boolean).sort()])) as Record<
    keyof SessionTags,
    string[]
  >;
}
