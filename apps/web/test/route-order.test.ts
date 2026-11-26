import { describe, expect, it } from 'vitest';
import type { PlanItem } from '@auto-invent/core';
import { routeOrder } from '../src/lib/route-order';

const at = (h: number, m = 0) => Date.UTC(2026, 11, 2, h, m);
const party = { kind: 'commitment', id: 'p', commitmentId: 'c1', title: 'Party', start: at(2, 30), end: at(5), placeId: 'venetian', commitmentKind: 'party' } as PlanItem;
const leg = (from: string, to: string, start: number, end: number) =>
  ({ kind: 'travel', id: `${from}-${to}`, start, end, leaveBy: start, leg: { from, to, mode: 'walk', minutes: 17, steps: [], reason: '' } }) as unknown as PlanItem;

describe('route order', () => {
  it('puts the trip to a party in front of it, even when it leaves after the party starts', () => {
    const there = leg('encore', 'venetian', at(2, 43), at(3));
    const home = leg('venetian', 'flamingo', at(5), at(5, 19));
    expect(routeOrder([party, there, home]).map((i) => i.id)).toEqual(['encore-venetian', 'p', 'venetian-flamingo']);
  });

  it('leaves an ordinary day alone', () => {
    const there = leg('encore', 'venetian', at(2, 10), at(2, 27));
    const home = leg('venetian', 'flamingo', at(5), at(5, 19));
    expect(routeOrder([there, party, home]).map((i) => i.id)).toEqual(['encore-venetian', 'p', 'venetian-flamingo']);
  });
});
