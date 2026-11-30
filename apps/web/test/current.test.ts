import { describe, expect, it } from 'vitest';
import type { Catalog, DayPlan, PlanItem, PlanRequest, World } from '@auto-invent/core';
import { currentOf, gapBefore, placeNow, stateOf, timeLeft, titleOf, whereIs, type Activity } from '../src/lib/current';

// An invented day: breakfast, a walk, a talk, a monorail ride, a workshop, then an evening mixer
// whose trip leaves after the mixer has started.
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const hotel = (id: string, where: 'leave' | 'return', time: number) => ({ kind: 'hotel', id, at: where, time, start: time, end: time, placeId: 'paris' }) as PlanItem;
const meal = (start: number, end: number, placeId: string, boxed = false) => ({ kind: 'meal', id: `meal-${start}`, meal: 'breakfast', start, end, placeId, boxed }) as PlanItem;
const session = (id: string, start: number, end: number, placeId: string) => ({ kind: 'session', id, sessionId: id, start, end, placeId }) as unknown as PlanItem;
const event = (id: string, start: number, end: number, placeId: string) => ({ kind: 'commitment', id, commitmentId: id, title: id, start, end, placeId, commitmentKind: 'party' }) as PlanItem;
const program = (id: string, start: number, end: number, virtual = false) => ({ kind: 'program', id, blockId: id, programKind: 'keynote', title: id, start, end, placeId: virtual ? null : 'venetian', virtual }) as PlanItem;
const leg = (from: string, to: string, start: number, end: number) =>
  ({ kind: 'travel', id: `${from}-${to}`, start, end, leaveBy: start, arriveBy: end, leg: { from, to, mode: 'walk', minutes: (end - start) / 60_000, steps: [], reason: '' } }) as unknown as PlanItem;

const items: PlanItem[] = [
  meal(at(7), at(7, 30), 'paris'),
  hotel('out', 'leave', at(7, 30)),
  leg('paris', 'caesars-forum', at(7, 30), at(7, 50)),
  session('TALK', at(8), at(9), 'caesars-forum'),
  leg('caesars-forum', 'mgm-grand', at(9, 20), at(9, 50)),
  session('WORKSHOP', at(10), at(12), 'mgm-grand'),
  event('Mixer', at(18), at(21), 'wynn'),
  leg('mgm-grand', 'wynn', at(18, 5), at(18, 35)),
  leg('wynn', 'paris', at(21), at(21, 25)),
  hotel('back', 'return', at(21, 25)),
];
const day: DayPlan = { date: '2026-12-01', items, stats: { sessions: 2, walkKm: 0, steps: 0, travelMin: 0, venues: [], cabLegs: 0 }, warnings: [] };
const ids = (c: ReturnType<typeof currentOf>) => ({ phase: c.phase, item: c.item?.id ?? null, next: c.nextStop?.id ?? null, leg: c.leg?.id ?? null });

describe('what is current', () => {
  it('is off for a day with no plan', () => {
    expect(currentOf(undefined, at(9)).phase).toBe('off');
  });

  it('before anything starts, points at the first stop and the trip to it', () => {
    expect(ids(currentOf(day, at(6, 30)))).toEqual({ phase: 'before', item: null, next: 'TALK', leg: 'paris-caesars-forum' });
  });

  it('counts a sit-down meal as the current thing', () => {
    const c = currentOf(day, at(7, 15));
    expect(ids(c)).toMatchObject({ phase: 'in', item: `meal-${at(7)}` });
    expect(c.progress).toBeCloseTo(0.5);
  });

  it('is on the way during a trip, with how far along', () => {
    const c = currentOf(day, at(7, 35));
    expect(ids(c)).toEqual({ phase: 'travel', item: 'paris-caesars-forum', next: 'TALK', leg: 'paris-caesars-forum' });
    expect(c.progress).toBeCloseTo(0.25);
  });

  it('is in a session, with the next stop and the trip to it', () => {
    const c = currentOf(day, at(8, 45));
    expect(ids(c)).toEqual({ phase: 'in', item: 'TALK', next: 'WORKSHOP', leg: 'caesars-forum-mgm-grand' });
    expect(c.progress).toBeCloseTo(0.75);
  });

  it('is between things once a session ends and before the trip leaves', () => {
    expect(ids(currentOf(day, at(9, 10)))).toEqual({ phase: 'gap', item: null, next: 'WORKSHOP', leg: 'caesars-forum-mgm-grand' });
  });

  it('prefers the session you are in to a keynote stream running at the same time', () => {
    const withStream: DayPlan = { ...day, items: [program('Keynote stream', at(8), at(10), true), ...items] };
    expect(currentOf(withStream, at(8, 30)).item?.id).toBe('TALK');
  });

  it('falls back to a program block when nothing else is on', () => {
    const only: DayPlan = { ...day, items: [program('Keynote', at(14), at(15))] };
    expect(ids(currentOf(only, at(14, 30)))).toMatchObject({ phase: 'in', item: 'Keynote' });
  });

  it('is on the way to a party that has started, until the trip ends', () => {
    expect(ids(currentOf(day, at(18, 10)))).toMatchObject({ phase: 'travel', item: 'mgm-grand-wynn' });
    expect(ids(currentOf(day, at(18, 40)))).toMatchObject({ phase: 'in', item: 'Mixer' });
  });

  it('is done once you are back at the hotel', () => {
    expect(currentOf(day, at(21, 30)).phase).toBe('after');
  });

  it('never treats a boxed lunch as the current thing', () => {
    const boxed: DayPlan = { ...day, items: [meal(at(12), at(12), 'mgm-grand', true)] };
    expect(currentOf(boxed, at(12)).item).toBeNull();
  });
});

describe('how each row stands', () => {
  it('marks what is done, what is on, what to leave for and what is next', () => {
    const now = at(8, 45);
    const c = currentOf(day, now);
    const states = Object.fromEntries(items.map((i) => [i.id, stateOf(i, c, now)]));
    expect(states).toMatchObject({
      out: 'past',
      'paris-caesars-forum': 'past',
      TALK: 'now',
      'caesars-forum-mgm-grand': 'leave',
      WORKSHOP: 'next',
      Mixer: 'later',
      back: 'later',
    });
  });

  it('leaves another day alone', () => {
    const c = currentOf(undefined, at(8, 45));
    expect(items.map((i) => stateOf(i, c, at(8, 45))).every((s) => s === 'later')).toBe(true);
  });
});

describe('where the marker goes', () => {
  it('between things, sits in front of the next row', () => {
    const now = at(9, 10);
    expect(gapBefore(items, currentOf(day, now), now)?.id).toBe('caesars-forum-mgm-grand');
  });

  it('sits on the row itself while something is on', () => {
    const now = at(8, 45);
    expect(gapBefore(items, currentOf(day, now), now)).toBeNull();
  });

  it('follows you: at a place, part-way along a trip, or where the last thing left you', () => {
    expect(placeNow(day, currentOf(day, at(8, 45)), at(8, 45))).toEqual({ at: 'caesars-forum' });
    expect(placeNow(day, currentOf(day, at(9, 35)), at(9, 35))).toEqual({ from: 'caesars-forum', to: 'mgm-grand', progress: 0.5 });
    expect(placeNow(day, currentOf(day, at(9, 10)), at(9, 10))).toEqual({ at: 'caesars-forum' });
    expect(placeNow(day, currentOf(day, at(13)), at(13))).toEqual({ at: 'mgm-grand' });
    expect(placeNow(day, currentOf(day, at(6)), at(6))).toEqual({ at: 'paris' });
  });
});

describe('time left', () => {
  it('rounds up to the minute and says when it is ending', () => {
    expect(timeLeft(at(9), at(8, 37))).toBe('23 min left');
    expect(timeLeft(at(9), at(7, 55))).toBe('1 h 5 min left');
    expect(timeLeft(at(9), at(9))).toBe('ending now');
  });
});

describe('what it is called and where it is', () => {
  const world = { places: new Map([['mgm-grand', { name: 'MGM Grand' }], ['wynn', { name: 'Wynn' }]]) } as unknown as World;
  const catalogWith = (room: string) => ({ byId: new Map([['WORKSHOP', { title: 'Build a thing', room }]]) }) as unknown as Catalog;
  const workshop = items.find((i) => i.id === 'WORKSHOP') as Activity;

  it('names a session by its title and a trip by where it goes', () => {
    expect(titleOf(workshop, catalogWith(''), world)).toBe('Build a thing');
    expect(titleOf(items.find((i) => i.id === 'mgm-grand-wynn') as Activity, null, world)).toBe('Walk to Wynn');
  });

  it('says the room, then the property, once', () => {
    expect(whereIs(workshop, catalogWith('MGM Grand | Level 2 | Room 210'), world, null)).toBe('Level 2, Room 210, MGM Grand');
    expect(whereIs(workshop, catalogWith('Level 2 | Room 210'), world, null)).toBe('Level 2, Room 210, MGM Grand');
    expect(whereIs(workshop, catalogWith(''), world, null)).toBe('MGM Grand');
  });

  it('uses the venue an attendee gave for their own event', () => {
    const mixer = items.find((i) => i.id === 'Mixer') as Activity;
    const request = { commitments: [{ id: 'Mixer', room: 'Rooftop Bar' }] } as unknown as PlanRequest;
    expect(whereIs(mixer, null, world, request)).toBe('Rooftop Bar, Wynn');
    expect(whereIs(mixer, null, world, null)).toBe('Wynn');
  });
});
