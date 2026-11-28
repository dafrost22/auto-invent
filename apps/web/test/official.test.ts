import { describe, expect, it } from 'vitest';
import { addOption, chooseOption, optionSet, removeCommitment, withRoom, type Commitment } from '@auto-invent/core';
import { officialChanges } from '../src/lib/official';

const ev = (id: string, title: string, start: number, extra: Partial<Commitment> = {}): Commitment => ({ id, title, start, end: start + 2 * 60 * 60_000, placeId: 'venetian', kind: 'event', ...extra });
const ids = (list: Commitment[]) => list.map((c) => c.id);
const pairs = (list: ReadonlyArray<readonly [Commitment, Commitment]>) => list.map(([was, now]) => [was.id, !!was.standby, !!now.standby]);

// What the official schedule needs after a change to the events an attendee holds.
describe('officialChanges', () => {
  const slot = optionSet([ev('A', 'Partner reception', 1000), ev('B', 'Rooftop party', 1000), ev('C', 'Team dinner', 1000)]);

  it('needs nothing when nothing about the events changed', () => {
    expect(officialChanges(slot, slot)).toEqual({ added: [], removed: [], switched: [], changed: [] });
  });

  it('re-labels both sides of a switch, and leaves the third option alone', () => {
    const r = officialChanges(slot, chooseOption(slot, 'B'));
    expect(pairs(r.switched)).toEqual([
      ['A', false, true],
      ['B', true, false],
    ]);
    expect([r.added, r.removed, r.changed]).toEqual([[], [], []]);
  });

  it('writes a new option as an option, and a new event as itself', () => {
    const one = [ev('A', 'Partner reception', 1000)];
    const r = officialChanges(one, addOption(one, ev('B', 'Rooftop party', 1000), 'A'));
    expect(r.added.map((c) => [c.id, !!c.standby])).toEqual([['B', true]]);
    // Joining a group changes nothing the official schedule shows for the pick.
    expect([r.switched, r.changed]).toEqual([[], []]);
    expect(ids(officialChanges(one, [...one, ev('D', 'Customer meeting', 9000, { kind: 'meeting' })]).added)).toEqual(['D']);
  });

  it('takes a removed pick off and promotes the option that takes over', () => {
    const r = officialChanges(slot, removeCommitment(slot, 'A'));
    expect(ids(r.removed)).toEqual(['A']);
    expect(pairs(r.switched)).toEqual([['B', true, false]]);
  });

  it('takes a removed option off in the form it had', () => {
    const r = officialChanges(slot, removeCommitment(slot, 'C'));
    expect(r.removed.map((c) => [c.id, !!c.standby])).toEqual([['C', true]]);
    expect([r.added, r.switched, r.changed]).toEqual([[], [], []]);
  });

  it('replaces an entry that says something out of date, pick or option', () => {
    const next = slot.map((c) => (c.id === 'A' ? withRoom(c, 'Rooftop Bar') : c.id === 'C' ? { ...c, start: c.start + 30 * 60_000 } : c));
    expect(pairs(officialChanges(slot, next).changed)).toEqual([
      ['A', false, false],
      ['C', true, true],
    ]);
  });
});
