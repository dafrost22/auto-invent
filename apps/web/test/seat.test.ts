import { describe, expect, it } from 'vitest';
import type { PlanItem, SessionItem, World } from '@auto-invent/core';
import { DATA_VERSION } from '../src/lib/world';
import { heldAfter, holdOf, isHeld, leaveEarlier } from '../src/lib/seat';
import logistics from '../../../data/logistics-2026.json';
import campus from '../../../data/campus.geo.json';
import monorail from '../../../data/transit/monorail.geo.json';
import formats from '../../../data/formats.json';
import paths from '../../../data/paths.json';

// An invented morning: a talk you hold a seat for at 10:00, reached by a walk.
const at = (h: number, m = 0) => Date.UTC(2026, 11, 2, h, m);
const world = { logistics: { reservedSeating: { releaseMin: 10, arriveMin: 15 } } } as unknown as World;
const talk = (over: Partial<SessionItem> = {}) => ({ kind: 'session', id: 'session:TALK', sessionId: 'TALK', start: at(10), end: at(11), placeId: 'encore', reserved: true, arriveBy: at(9, 50), ...over }) as SessionItem;
const walk = (start: number, end: number, to = 'encore') => ({ kind: 'travel', id: 'walk', start, end, leaveBy: start, arriveBy: end, leg: { from: 'wynn', to, mode: 'walk', minutes: (end - start) / 60_000 } }) as unknown as PlanItem;

describe('a reserved seat', () => {
  it('is to be taken 15 minutes early, and goes to walk-ups 10 minutes before the start', () => {
    const h = holdOf(talk(), world, at(9));
    expect(h.by).toBe(at(9, 45));
    expect(h.releasedAt).toBe(at(9, 50));
  });

  it('keeps the plan\u2019s own arrival time when that is earlier still', () => {
    expect(holdOf(talk({ arriveBy: at(9, 40) }), world, at(9)).by).toBe(at(9, 40));
  });

  it('counts down: time in hand, be seated now, released, started', () => {
    expect(holdOf(talk(), world, at(9, 44)).state).toBe('ahead');
    expect(holdOf(talk(), world, at(9, 45)).state).toBe('go');
    expect(holdOf(talk(), world, at(9, 50)).state).toBe('released');
    expect(holdOf(talk(), world, at(10)).state).toBe('started');
  });

  it('falls back to 15 and 10 minutes when the data does not say', () => {
    const bare = { logistics: {} } as unknown as World;
    expect(holdOf(talk(), bare, at(9))).toMatchObject({ by: at(9, 45), releasedAt: at(9, 50) });
  });

  it('is known from the plan or from the official schedule', () => {
    expect(isHeld(talk(), null)).toBe(true);
    expect(isHeld(talk({ reserved: false }), { reserved: ['TALK'] })).toBe(true);
    expect(isHeld(talk({ reserved: false }), { reserved: [] })).toBe(false);
    expect(isHeld(walk(at(9), at(9, 30)), { reserved: ['TALK'] })).toBe(false);
  });
});

describe('a trip to a reserved seat', () => {
  it('has to leave earlier when it was planned to arrive after the seat-by time', () => {
    const h = holdOf(talk(), world, at(9));
    expect(leaveEarlier(at(9, 50), h)).toBe(5);
    expect(leaveEarlier(at(9, 45), h)).toBe(0);
    expect(leaveEarlier(at(9, 30), h)).toBe(0);
  });

  it('is the trip whose next stop is a session you hold a seat for', () => {
    const items = [walk(at(9, 20), at(9, 50)), talk()];
    expect(heldAfter(items, 0, null)?.sessionId).toBe('TALK');
    expect(heldAfter([walk(at(9, 20), at(9, 50)), talk({ reserved: false })], 0, { reserved: [] })).toBeNull();
    // A trip somewhere else first is not the trip to the seat.
    expect(heldAfter([walk(at(9, 20), at(9, 50), 'venetian'), talk()], 0, null)).toBeNull();
  });
});

describe('the plan-data fingerprint', () => {
  const fnv = (parts: unknown[]) => {
    let h = 0x811c9dc5;
    for (const part of parts) {
      const s = JSON.stringify(part);
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    }
    return h.toString(36);
  };

  it('ignores reserved-seat timing, so changing it never replans a week that is in use', () => {
    const { reservedSeating, ...rest } = logistics;
    expect(reservedSeating).toBeDefined();
    expect(DATA_VERSION).toBe(fnv([campus, monorail, rest, formats, paths]));
    expect(DATA_VERSION).not.toBe(fnv([campus, monorail, logistics, formats, paths]));
  });
});
