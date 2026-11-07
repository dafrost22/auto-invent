/**
 * Bootstrap mode: a fully invented, re:Invent-shaped catalog. Used until real snapshots exist.
 */
import type { LeakIndex } from './guardrail';
import { createRng, type Rng, type Weighted } from './rng';
import { DAY_WINDOWS, EVENT_TIMEZONE, RoomAllocator, fromMinutes, overlaps, pickVenue, startTimeGrid, toMinutes, type DayWindow } from './schedule';
import { ContentFactory } from './text';
import type { SeatAvailability, Session, Speaker, TagField } from './types';
import {
  CERTIFICATIONS,
  DEFAULT_LEVEL_WEIGHTS,
  EXECUTIVE_SUMMIT,
  INDUSTRIES,
  LEVELS,
  ROLE_TO_PERSONA,
  SEGMENTS,
  TRACKS,
  TRACK_BY_PREFIX,
  TYPE_DEFS,
  type TrackDef,
  type TypeDef,
} from './vocab';

export type Tags = Partial<Record<TagField, string[]>>;

export const DEFAULT_BOOTSTRAP_GROUPS = 860;

/** Topic → track, for adding a coherent service from a secondary topic. First track wins (CNS for Containers). */
export const TRACK_BY_TOPIC: ReadonlyMap<string, TrackDef> = (() => {
  const m = new Map<string, TrackDef>();
  for (const t of TRACKS) if (!m.has(t.topic)) m.set(t.topic, t);
  return m;
})();

export const levelLabel = (level: number) => LEVELS[Math.min(3, Math.max(0, Math.round(level / 100) - 1))] as string;
export const levelNumber = (label: string | undefined): number | undefined => {
  const m = label ? /^(\d)00/.exec(label.trim()) : null;
  return m ? Number(m[1]) * 100 : undefined;
};

const SEAT_BANDS = ['available', 'limited', 'veryLimited', 'unavailable'] as const;

const TYPE_LEVEL_WEIGHTS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  'Innovation talk': [15, 55, 25, 5],
  'Lightning talk': [12, 45, 33, 10],
  'Gamified learning': [5, 35, 45, 15],
  Workshop: [5, 30, 45, 20],
  'Code talk': [3, 27, 48, 22],
};

function pickLevel(rng: Rng, track: TrackDef, type: TypeDef): number {
  const w = track.levelWeights ?? TYPE_LEVEL_WEIGHTS[type.type] ?? DEFAULT_LEVEL_WEIGHTS;
  return rng.weighted([
    [100, w[0]],
    [200, w[1]],
    [300, w[2]],
    [400, w[3]],
  ]);
}

function makeTags(rng: Rng, track: TrackDef, type: TypeDef, level: number, certServices?: readonly string[]): Tags {
  const secondaryCount = rng.weighted([
    [0, 0.5],
    [1, 0.4],
    [2, 0.1],
  ] as const);
  const topics = [track.topic, ...rng.weightedSample(track.secondaryTopics, secondaryCount).filter((t) => t !== track.topic)];

  let services: string[];
  if (certServices) services = [...certServices];
  else {
    const k =
      type.type === 'Lightning talk'
        ? rng.weighted([
            [1, 0.6],
            [2, 0.4],
          ] as const)
        : rng.weighted([
            [1, 0.3],
            [2, 0.35],
            [3, 0.25],
            [4, 0.1],
          ] as const);
    services = rng.weightedSample(track.services, k);
    const secondary = topics[1] ? TRACK_BY_TOPIC.get(topics[1]) : undefined;
    if (secondary && services.length < 4 && rng.chance(0.25)) {
      const extra = rng.weighted(secondary.services);
      if (!services.includes(extra)) services.push(extra);
    }
  }

  const roles = rng.weightedSample(
    track.roles,
    rng.weighted([
      [1, 0.35],
      [2, 0.45],
      [3, 0.2],
    ] as const),
  );
  const areas = rng.weightedSample(
    track.areas,
    rng.weighted([
      [0, 0.1],
      [1, 0.4],
      [2, 0.35],
      [3, 0.15],
    ] as const),
  );
  if (track.prefix !== 'AIM' && !areas.includes('Generative AI') && rng.chance(0.12)) areas.push('Generative AI');

  const industries = certServices || !rng.chance(0.12) ? [] : [rng.weighted(INDUSTRIES)];
  const segments = rng.weightedSample(
    SEGMENTS,
    rng.weighted([
      [0, 0.45],
      [1, 0.4],
      [2, 0.15],
    ] as const),
  );
  if ((industries[0] === 'Government' || industries[0] === 'Education') && !segments.includes('Public Sector')) segments.push('Public Sector');

  const features = [...rng.weighted(type.features)];

  const tracks: string[] = [];
  if (rng.chance(0.18)) {
    if (segments.includes('Startup')) tracks.push('Startups');
    else if (industries.length) tracks.push('Industry Solutions');
    else if (segments.includes('Public Sector')) tracks.push('Public Sector');
    else if (['BIZ', 'ENT', 'SUS'].includes(track.prefix) && level <= 200) tracks.push('Executive Insights');
    else
      tracks.push(
        rng.weighted([
          ['Developer Community', 3],
          ['Partner Solutions', 1],
        ] as const),
      );
  }

  const customerPersonas = rng.chance(0.75) ? [...new Set(roles.map((r) => ROLE_TO_PERSONA[r]).filter((p): p is string => Boolean(p)))] : [];

  return { tracks, topics, services, roles, areasOfInterest: areas, industries, segments, features, customerPersonas };
}

type Instance = { date: string; venue: string; start: number; length: number };

type Group = {
  typeDef: TypeDef;
  track: TrackDef;
  level: number;
  tags: Tags;
  title: string;
  abstract: string;
  speakers: Speaker[];
  length: number;
  instances: Instance[];
  restricted: boolean;
  base: string;
};

function dayWeights(length: number): Weighted<DayWindow> {
  return DAY_WINDOWS.filter((w) => toMinutes(w.end) - toMinutes(w.start) >= length).map(
    (w) => [w, (toMinutes(w.end) - toMinutes(w.start)) * w.venues.length] as const,
  );
}

function scheduleInstance(rng: Rng, g: Pick<Group, 'typeDef' | 'track' | 'length'>, siblings: readonly Instance[]): Instance {
  const allowQuarter = g.typeDef.type === 'Lightning talk';
  const days = dayWeights(g.length);
  for (let attempt = 0; attempt < 80; attempt++) {
    let window: DayWindow;
    if (siblings.length && rng.chance(0.75)) {
      const other = days.filter(([w]) => !siblings.some((s) => s.date === w.date));
      window = rng.weighted(other.length ? other : days);
    } else window = rng.weighted(days);
    // Security deep-dives cluster at Wynn on Thursday.
    const venue = pickVenue(rng, window, (v) => (g.track.prefix === 'SEC' && window.weekday === 'Thu' && v === 'Wynn' ? 4 : 1));
    const start = rng.weighted(startTimeGrid(window, g.length, allowQuarter));
    const candidate: Instance = { date: window.date, venue, start, length: g.length };
    const clash = siblings.some(
      (s) => s.date === candidate.date && (s.venue === candidate.venue || overlaps([s.start, s.start + s.length], [start, start + g.length], 30)),
    );
    if (!clash) return candidate;
  }
  throw new Error('Could not schedule a repeat instance');
}

function nextCodeNumber(counters: Map<string, number>, rng: Rng, prefix: string, level: number): string {
  const key = `${prefix}${level}`;
  const n = (counters.get(key) ?? 0) + 1 + (rng.chance(0.3) ? rng.int(1, 3) : 0);
  counters.set(key, n);
  const digit = level / 100;
  return n <= 99 ? `${digit}${String(n).padStart(2, '0')}` : `${digit}${String(n).padStart(3, '0')}`;
}

function seatsFor(rng: Rng, type: TypeDef): { isReservable: boolean; seatAvailability: SeatAvailability } {
  if (type.seats === 'walkUp' || !rng.chance(type.reservable)) return { isReservable: false, seatAvailability: 'walkUp' };
  const [a, l, v, u] = type.seats;
  return {
    isReservable: true,
    seatAvailability: rng.weighted([
      [SEAT_BANDS[0], a],
      [SEAT_BANDS[1], l],
      [SEAT_BANDS[2], v],
      [SEAT_BANDS[3], u],
    ]),
  };
}

/** Assigns sessionIds for a group's instances: a lone session keeps the base code; repeats get -R, -R1, -R2 in time order. */
export function instanceCodes(base: string, count: number): string[] {
  if (count <= 1) return [base];
  return Array.from({ length: count }, (_, i) => (i === 0 ? `${base}-R` : `${base}-R${i}`));
}

export type BootstrapOptions = {
  seed: number;
  /** Distinct content groups before repeats (default 860 → about 1,000 sessions). */
  groups?: number;
  /** Optional real snapshot to keep clear of. */
  leakIndex?: LeakIndex;
};

export function generateBootstrapSessions(opts: BootstrapOptions): Session[] {
  const root = createRng(opts.seed);
  const rPlan = root.fork('plan');
  const rTags = root.fork('tags');
  const rText = root.fork('text');
  const rSpeakers = root.fork('speakers');
  const rSched = root.fork('schedule');
  const rSeats = root.fork('seats');
  const rCodes = root.fork('codes');
  const factory = new ContentFactory(opts.leakIndex);
  const groupCount = opts.groups ?? DEFAULT_BOOTSTRAP_GROUPS;
  const certQueue: Array<(typeof CERTIFICATIONS)[number]> = [];

  const groups: Group[] = [];
  for (let i = 0; i < groupCount; i++) {
    const typeDef = rPlan.weighted(TYPE_DEFS.map((t) => [t, t.share] as const));
    let track: TrackDef;
    let level: number;
    let cert: (typeof CERTIFICATIONS)[number] | undefined;
    if (typeDef.type === 'Exam prep') {
      if (certQueue.length === 0) certQueue.push(...rPlan.shuffle(CERTIFICATIONS));
      cert = certQueue.shift() as (typeof CERTIFICATIONS)[number];
      track = TRACK_BY_PREFIX.get(cert.prefix) as TrackDef;
      level = cert.level;
    } else {
      track = rPlan.weighted(TRACKS.map((t) => [t, t.weight] as const));
      level = pickLevel(rPlan, track, typeDef);
    }
    const length = rPlan.pick(typeDef.lengths);
    const tags = makeTags(rTags, track, typeDef, level, cert?.services);
    const content = factory.make(
      rText,
      {
        track,
        type: typeDef.type,
        level,
        services: tags.services ?? [],
        roles: tags.roles ?? [],
        industry: tags.industries?.[0],
        cert: cert?.name,
      },
      { adjustServices: !cert },
    );
    const { title, abstract } = content;
    tags.services = content.services;
    const speakers = factory.speakers(rSpeakers, rSpeakers.weighted(typeDef.speakerCounts));
    const restricted =
      ['Breakout session', 'Chalk talk', 'Innovation talk'].includes(typeDef.type) &&
      level <= 200 &&
      ['BIZ', 'ENT', 'AIM', 'SUS', 'SEC', 'ARC'].includes(track.prefix) &&
      rPlan.chance(0.25);
    const repeats = rPlan.chance(typeDef.repeatRate)
      ? rPlan.weighted([
          [1, 0.7],
          [2, 0.3],
        ] as const)
      : 0;
    const g: Group = { typeDef, track, level, tags, title, abstract, speakers, length, instances: [], restricted, base: '' };
    for (let r = 0; r <= repeats; r++) g.instances.push(scheduleInstance(rSched, g, g.instances));
    groups.push(g);
  }

  const counters = new Map<string, number>();
  for (const g of groups) g.base = `DMO-${g.track.prefix}${nextCodeNumber(counters, rCodes, g.track.prefix, g.level)}`;

  type Draft = { session: Session; inst: Instance; roomClass: 'hall' | 'room' };
  const drafts: Draft[] = [];
  for (const g of groups) {
    const ordered = g.instances.slice().sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.venue.localeCompare(b.venue));
    const ids = instanceCodes(g.base, ordered.length);
    ordered.forEach((inst, i) => {
      const id = ids[i] as string;
      const seats = seatsFor(rSeats, g.typeDef);
      const session: Session = {
        sessionId: id,
        abbreviation: id,
        title: g.title,
        abstract: g.abstract,
        type: g.typeDef.type,
        level: levelLabel(g.level),
        venue: inst.venue,
        isAllDaySession: false,
        isReservable: seats.isReservable,
        seatAvailability: seats.seatAvailability,
        sessionTime: { date: inst.date, time: fromMinutes(inst.start), length: String(inst.length), timezone: EVENT_TIMEZONE },
        speakers: g.speakers.map((s) => ({ ...s })),
        ...Object.fromEntries(Object.entries(g.tags).map(([k, v]) => [k, v?.slice()])),
        experiences: g.restricted ? [EXECUTIVE_SUMMIT] : [],
      };
      drafts.push({ session, inst, roomClass: g.typeDef.roomClass });
    });
  }

  const rooms = new RoomAllocator();
  drafts
    .slice()
    .sort((a, b) => a.inst.date.localeCompare(b.inst.date) || a.inst.start - b.inst.start || a.session.sessionId.localeCompare(b.session.sessionId))
    .forEach((d) => {
      d.session.room = rooms.allocate(d.inst.venue, d.roomClass, d.inst.date, d.inst.start, d.inst.start + d.inst.length);
    });

  return [...drafts.map((d) => d.session), ...allDayItems(factory)];
}

/** Self-paced labs (Mon–Thu at three venues) and the Expo (Mon–Thu at The Venetian). */
export function allDayItems(factory = new ContentFactory()): Session[] {
  const labsTitle = factory.fixedTitle(['Self-paced labs', 'Self-paced labs (demo)', 'Open lab hours (demo)']);
  const expoTitle = factory.fixedTitle(['Expo', 'Expo (demo)', 'Expo hall (demo)']);
  const labsAbstract =
    factory.fixedAbstract([
      'Drop in any time to work through guided labs at your own pace, from introductory exercises to advanced builds. Lab stations and proctors are available throughout the day.',
    ]) ?? 'Drop in any time to work through guided labs at your own pace.';
  const expoAbstract =
    factory.fixedAbstract([
      'Explore the expo floor with sponsor booths, product demos, and community lounges. Stop by between sessions; no reservation needed.',
    ]) ?? 'Explore the expo floor between sessions.';
  const labVenues = ['Caesars Forum', 'Caesars Palace', 'The Venetian'];
  const labHours: Record<string, [string, string]> = {
    '2026-11-30': ['08:00', '17:30'],
    '2026-12-01': ['11:30', '17:30'],
    '2026-12-02': ['08:00', '17:30'],
    '2026-12-03': ['08:00', '17:30'],
  };
  const expoHours: Record<string, [string, string]> = {
    '2026-11-30': ['16:00', '19:00'],
    '2026-12-01': ['10:00', '18:00'],
    '2026-12-02': ['10:00', '18:00'],
    '2026-12-03': ['10:00', '16:00'],
  };
  const out: Session[] = [];
  const item = (code: string, title: string, abstract: string, type: string, venue: string, room: string, date: string, [from, to]: [string, string], features: string[]) =>
    out.push({
      sessionId: code,
      abbreviation: code,
      title,
      abstract,
      type,
      venue,
      room,
      isAllDaySession: true,
      sessionTime: { date, time: from, length: String(toMinutes(to) - toMinutes(from)), timezone: EVENT_TIMEZONE },
      features,
    });
  let n = 0;
  for (const [date, hours] of Object.entries(labHours)) {
    for (const venue of labVenues) {
      n++;
      item(`DMO-SPL${String(n).padStart(3, '0')}`, labsTitle, labsAbstract, 'Self-paced labs', venue, 'Self-Paced Lab Hall', date, hours, ['Hands-on']);
    }
  }
  n = 0;
  for (const [date, hours] of Object.entries(expoHours)) {
    n++;
    item(`DMO-EXP${String(n).padStart(3, '0')}`, expoTitle, expoAbstract, 'Expo', 'The Venetian', 'Expo Hall', date, hours, ['Interactive']);
  }
  return out;
}
