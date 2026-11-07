/**
 * Anonymize mode: keep the shape of a real catalog snapshot, replace all of its content.
 *
 * Kept: venue set, dates and the time-slot grid, the mix of lengths, types and levels, tag
 * vocabularies and how tags co-occur, repeat frequency, the seat-availability mix, all-day items.
 * Replaced: ids and codes (DMO prefix), titles, abstracts, speakers, room names; start times are
 * re-sampled from the real distribution; tag sets are re-sampled per session.
 */
import { LeakIndex, baseCode, normalizeText } from './guardrail';
import { levelNumber, instanceCodes, TRACK_BY_TOPIC } from './bootstrap';
import { sortSessions } from './catalog';
import { createRng, type Rng } from './rng';
import { RoomAllocator, fromMinutes, overlaps, toMinutes } from './schedule';
import { ContentFactory } from './text';
import { TAG_FIELDS, type Session, type TagField } from './types';
import { GENERIC_TRACK, TRACKS, TYPE_BY_NAME, type TrackDef } from './vocab';

const NO_TOPIC = '∅';

// ---------------------------------------------------------------------------
// Shape model
// ---------------------------------------------------------------------------

type Counter = Map<string, number>;
const bump = (m: Counter, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const pushTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};
const sortedEntries = (m: Counter) => [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const primaryOf = (s: Session) => s.topics?.[0] ?? NO_TOPIC;
const lengthOf = (s: Session) => Number(s.sessionTime?.length) || 0;
const isTimed = (s: Session) => !s.isAllDaySession && Boolean(s.sessionTime?.date && s.sessionTime.time && s.sessionTime.length);

/** Everything about the source's shape that the output is re-sampled from. No text content. */
export class ShapeModel {
  private readonly primaryByTypeVenue = new Map<string, string[]>();
  private readonly primaryByType = new Map<string, string[]>();
  private readonly primaryAll: string[] = [];
  private readonly topicExtraCounts = new Map<string, number[]>();
  private readonly topicCooccur = new Map<string, Counter>();
  private readonly fieldCounts = new Map<string, number[]>();
  private readonly fieldValues = new Map<string, Counter>();
  private readonly featuresByType = new Map<string, string[][]>();
  private readonly prefixByTopic = new Map<string, Counter>();

  readonly dayBounds = new Map<string, { start: number; end: number }>();
  private readonly startsByDateLen = new Map<string, number[]>();
  private readonly startsByLen = new Map<number, number[]>();
  private readonly startsAll: number[] = [];

  constructor(source: readonly Session[]) {
    for (const s of source) {
      const primary = primaryOf(s);
      const type = s.type ?? '';
      pushTo(this.primaryByTypeVenue, `${type}|${s.venue ?? ''}|${s.isAllDaySession ? 1 : 0}`, primary);
      pushTo(this.primaryByType, `${type}|${s.isAllDaySession ? 1 : 0}`, primary);
      this.primaryAll.push(primary);

      const topics = s.topics ?? [];
      pushTo(this.topicExtraCounts, primary, Math.max(0, topics.length - 1));
      const co = this.topicCooccur.get(primary) ?? new Map();
      for (const t of topics.slice(1)) bump(co, t);
      this.topicCooccur.set(primary, co);

      for (const f of TAG_FIELDS) {
        if (f === 'topics' || f === 'features') continue;
        const values = s[f] ?? [];
        pushTo(this.fieldCounts, `${primary}|${f}`, values.length);
        const counter = this.fieldValues.get(`${primary}|${f}`) ?? new Map();
        for (const v of values) bump(counter, v);
        this.fieldValues.set(`${primary}|${f}`, counter);
      }
      pushTo(this.featuresByType, type, [...(s.features ?? [])]);

      const m = /^([A-Z]{2,4})\d/.exec((s.abbreviation ?? '').toUpperCase());
      if (m?.[1]) {
        const c = this.prefixByTopic.get(primary) ?? new Map();
        bump(c, m[1]);
        this.prefixByTopic.set(primary, c);
      }

      if (isTimed(s)) {
        const date = s.sessionTime?.date as string;
        const start = toMinutes(s.sessionTime?.time as string);
        const len = lengthOf(s);
        if (Number.isNaN(start)) continue;
        const b = this.dayBounds.get(date);
        this.dayBounds.set(date, { start: Math.min(b?.start ?? start, start), end: Math.max(b?.end ?? start + len, start + len) });
        pushTo(this.startsByDateLen, `${date}|${len}`, start);
        pushTo(this.startsByLen, len, start);
        this.startsAll.push(start);
      }
    }
  }

  samplePrimaryTopic(rng: Rng, s: Session): string {
    const allDay = s.isAllDaySession ? 1 : 0;
    const byTV = this.primaryByTypeVenue.get(`${s.type ?? ''}|${s.venue ?? ''}|${allDay}`) ?? [];
    if (byTV.length >= 3) return rng.pick(byTV);
    const byT = this.primaryByType.get(`${s.type ?? ''}|${allDay}`) ?? [];
    if (byT.length >= 1) return rng.pick(byT);
    return this.primaryAll.length ? rng.pick(this.primaryAll) : NO_TOPIC;
  }

  /** A fresh tag set for a session whose primary topic is `primary` and whose type is `type`. */
  sampleTags(rng: Rng, primary: string, type: string): Partial<Record<TagField, string[]>> {
    const tags: Partial<Record<TagField, string[]>> = {};
    if (primary !== NO_TOPIC) {
      const extra = rng.pick(this.topicExtraCounts.get(primary) ?? [0]);
      const co = sortedEntries(this.topicCooccur.get(primary) ?? new Map()).filter(([t]) => t !== primary);
      tags.topics = [primary, ...rng.weightedSample(co, extra)];
    }
    for (const f of TAG_FIELDS) {
      if (f === 'topics' || f === 'features') continue;
      const k = rng.pick(this.fieldCounts.get(`${primary}|${f}`) ?? [0]);
      if (k === 0) continue;
      tags[f] = rng.weightedSample(sortedEntries(this.fieldValues.get(`${primary}|${f}`) ?? new Map()), k);
    }
    const features = this.featuresByType.get(type);
    if (features?.length) tags.features = [...rng.pick(features)];
    return tags;
  }

  /** Code prefix used by the source for this topic (letters only, e.g. "AIM"). */
  sourcePrefix(primary: string): string | undefined {
    const c = this.prefixByTopic.get(primary);
    if (!c) return undefined;
    return sortedEntries(c).sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  /**
   * A start time for a session of `length` minutes on `date`, drawn from the real start-time
   * distribution (same date and length first, then same length, then any), within that day's bounds.
   */
  sampleStart(rng: Rng, date: string, length: number, fallback: number): number {
    const bounds = this.dayBounds.get(date);
    if (!bounds) return fallback;
    const fits = (t: number) => t >= bounds.start && t + length <= bounds.end;
    const pools = [this.startsByDateLen.get(`${date}|${length}`) ?? [], this.startsByLen.get(length) ?? [], this.startsAll];
    for (const pool of pools) {
      const ok = pool.filter(fits);
      if (new Set(ok).size >= 3) return rng.pick(ok);
    }
    const any = this.startsAll.filter(fits);
    return any.length ? rng.pick(any) : fallback;
  }
}

// ---------------------------------------------------------------------------
// Grouping repeats
// ---------------------------------------------------------------------------

/** Group source sessions that are repeats of each other: same base code (…-R, -R1, …) and same title. */
export function groupSourceRepeats(source: readonly Session[]): Session[][] {
  const groups = new Map<string, Session[]>();
  for (const s of source) {
    const code = s.abbreviation?.trim();
    const key = code ? `C:${baseCode(code)}|${normalizeText(s.title)}` : `T:${normalizeText(s.title)}|${s.type ?? ''}|${s.isAllDaySession ? 1 : 0}`;
    pushTo(groups, key, s);
  }
  const byStart = (a: Session, b: Session) =>
    (a.sessionTime?.date ?? '').localeCompare(b.sessionTime?.date ?? '') ||
    (a.sessionTime?.time ?? '').localeCompare(b.sessionTime?.time ?? '') ||
    a.sessionId.localeCompare(b.sessionId);
  return [...groups.values()].map((g) => g.sort(byStart)).sort((a, b) => (a[0] as Session).sessionId.localeCompare((b[0] as Session).sessionId));
}

// ---------------------------------------------------------------------------
// Anonymize
// ---------------------------------------------------------------------------

function resolveTrack(primary: string, services: readonly string[]): TrackDef {
  const overlap = (t: TrackDef) => services.filter((s) => t.services.some(([n]) => n === s)).length;
  const sameTopic = TRACKS.filter((t) => t.topic === primary);
  if (sameTopic.length) return sameTopic.reduce((best, t) => (overlap(t) > overlap(best) ? t : best));
  if (TRACK_BY_TOPIC.has(primary)) return TRACK_BY_TOPIC.get(primary) as TrackDef;
  let best: TrackDef | undefined;
  let bestScore = 0;
  for (const t of TRACKS) {
    const score = overlap(t);
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return best ?? GENERIC_TRACK;
}

type AllDayKind = { prefix: string; titles: string[]; abstracts: string[]; room: string };

function allDayKind(s: Session): AllDayKind {
  const hint = `${s.type ?? ''} ${s.title}`.toLowerCase();
  if (/expo/.test(hint))
    return {
      prefix: 'EXP',
      titles: ['Expo hall (demo)', 'Expo floor (demo)'],
      abstracts: ['Browse sponsor booths, product demos, and community lounges between sessions. No reservation needed.'],
      room: 'Expo Hall',
    };
  if (/lab|self[- ]paced|learning|training/.test(hint))
    return {
      prefix: 'SPL',
      titles: ['Self-paced lab hours (demo)', 'Hands-on lab hall (demo)'],
      abstracts: ['Drop in to work through guided labs at your own pace, with proctors on hand throughout the day.'],
      room: 'Lab Hall',
    };
  if (/lounge|hub|cafe|café/.test(hint))
    return {
      prefix: 'LNG',
      titles: ['Attendee lounge (demo)', 'Community hub (demo)'],
      abstracts: ['A place to recharge, meet other attendees, and catch up on email between sessions.'],
      room: 'Lounge',
    };
  if (/meal|lunch|breakfast|dinner|snack/.test(hint))
    return {
      prefix: 'MEL',
      titles: ['Meal service (demo)', 'Dining hall (demo)'],
      abstracts: ['Grab a meal or a snack between sessions.'],
      room: 'Dining Hall',
    };
  return {
    prefix: 'ACT',
    titles: ['Campus activity (demo)', 'Open activity (demo)'],
    abstracts: ['A drop-in activity that runs throughout the day. No reservation needed.'],
    room: 'Activity Area',
  };
}

export type AnonymizeOptions = { seed: number };

export function anonymizeSessions(input: readonly Session[], opts: AnonymizeOptions): Session[] {
  const source = sortSessions(input.filter((s) => typeof s.sessionId === 'string' && typeof s.title === 'string'));
  const leaks = new LeakIndex(source);
  const shape = new ShapeModel(source);
  const root = createRng(opts.seed);
  const rTags = root.fork('tags');
  const rText = root.fork('text');
  const rSpeakers = root.fork('speakers');
  const rTimes = root.fork('times');
  const rCodes = root.fork('codes');
  const factory = new ContentFactory(leaks);
  const counters = new Map<string, number>();
  const usedBases = new Set<string>();

  const newBase = (prefix: string, level: number | undefined): string => {
    const digit = level ? String(level / 100) : '0';
    const key = `${prefix}${digit}`;
    for (;;) {
      const n = (counters.get(key) ?? 0) + 1 + (rCodes.chance(0.3) ? rCodes.int(1, 3) : 0);
      counters.set(key, n);
      const base = `DMO-${prefix}${digit}${String(n).padStart(n <= 99 ? 2 : 3, '0')}`;
      if (!usedBases.has(base) && leaks.checkCode(base).length === 0 && leaks.checkText(base).length === 0) {
        usedBases.add(base);
        return base;
      }
    }
  };

  type Draft = { session: Session; start: number; length: number; roomClass: 'hall' | 'room'; fixedRoom?: string; hadRoom: boolean };
  const drafts: Draft[] = [];

  for (const group of groupSourceRepeats(source)) {
    const first = group[0] as Session;
    const type = first.type ?? '';
    const level = levelNumber(first.level);
    const allDay = Boolean(first.isAllDaySession);

    const primary = shape.samplePrimaryTopic(rTags, first);
    const tags = shape.sampleTags(rTags, primary, type);

    let title: string;
    let abstract: string | undefined;
    let base: string;
    let speakers = factory.speakers(rSpeakers, Math.min(3, first.speakers?.length ?? 0));
    let fixedRoom: string | undefined;
    if (allDay) {
      const kind = allDayKind(first);
      title = factory.fixedTitle(kind.titles);
      abstract = first.abstract ? factory.fixedAbstract(kind.abstracts) : undefined;
      base = newBase(kind.prefix, undefined);
      fixedRoom = kind.room;
      speakers = [];
    } else {
      const track = resolveTrack(primary, tags.services ?? []);
      const content = factory.make(rText, {
        track,
        type,
        level: level ?? 200,
        services: tags.services ?? [],
        roles: tags.roles ?? [],
        industry: tags.industries?.[0],
      });
      title = content.title;
      abstract = first.abstract ? content.abstract : undefined;
      if (tags.services) tags.services = content.services;
      const prefix = track === GENERIC_TRACK ? (shape.sourcePrefix(primary) ?? 'GEN') : track.prefix;
      base = newBase(prefix, level);
    }

    // Re-sample start times; siblings on the same date and venue must not overlap.
    const placed: Array<{ date: string; venue: string; start: number; length: number }> = [];
    const instances = group.map((s) => {
      const date = s.sessionTime?.date;
      const len = lengthOf(s);
      const original = s.sessionTime?.time ? toMinutes(s.sessionTime.time) : Number.NaN;
      let start = original;
      if (isTimed(s) && date) {
        for (let attempt = 0; attempt < 25; attempt++) {
          start = shape.sampleStart(rTimes, date, len, original);
          const clash = placed.some(
            (p) => p.date === date && p.venue === (s.venue ?? '') && overlaps([p.start, p.start + p.length], [start, start + len]),
          );
          if (!clash) break;
        }
        placed.push({ date, venue: s.venue ?? '', start, length: len });
      }
      return { s, start, len };
    });
    instances.sort(
      (a, b) =>
        (a.s.sessionTime?.date ?? '').localeCompare(b.s.sessionTime?.date ?? '') ||
        (Number.isNaN(a.start) ? 0 : a.start) - (Number.isNaN(b.start) ? 0 : b.start) ||
        a.s.sessionId.localeCompare(b.s.sessionId),
    );
    const ids = instanceCodes(base, instances.length);

    instances.forEach(({ s, start, len }, i) => {
      const id = ids[i] as string;
      const t = s.sessionTime;
      const session: Session = {
        sessionId: id,
        abbreviation: id,
        title,
        abstract,
        type: s.type,
        level: first.level,
        venue: s.venue,
        isAllDaySession: s.isAllDaySession,
        isReservable: s.isReservable,
        seatAvailability: s.seatAvailability,
        sessionTime: t
          ? {
              date: t.date,
              time: t.time === undefined ? undefined : Number.isNaN(start) ? t.time : fromMinutes(start),
              length: t.length,
              timezone: t.timezone,
            }
          : undefined,
        speakers: speakers.map((sp) => ({ ...sp })),
        ...Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, v?.slice()])),
      };
      drafts.push({
        session,
        start: Number.isNaN(start) ? 0 : start,
        length: len,
        roomClass: TYPE_BY_NAME.get(s.type ?? '')?.roomClass ?? 'room',
        fixedRoom,
        hadRoom: typeof s.room === 'string' && s.room.length > 0,
      });
    });
  }

  const rooms = new RoomAllocator();
  drafts
    .slice()
    .sort(
      (a, b) =>
        (a.session.sessionTime?.date ?? '').localeCompare(b.session.sessionTime?.date ?? '') ||
        a.start - b.start ||
        a.session.sessionId.localeCompare(b.session.sessionId),
    )
    .forEach((d) => {
      if (!d.hadRoom) return;
      if (d.fixedRoom) d.session.room = d.fixedRoom;
      else if (d.session.venue)
        d.session.room = rooms.allocate(d.session.venue, d.roomClass, d.session.sessionTime?.date ?? '', d.start, d.start + d.length);
      else d.session.room = rooms.allocate('(no venue)', d.roomClass, d.session.sessionTime?.date ?? '', d.start, d.start + d.length);
    });

  return drafts.map((d) => d.session);
}
