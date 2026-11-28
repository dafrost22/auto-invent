import { describe, expect, it } from 'vitest';
import { normalizeCatalog } from '../src/catalog';
import { activeCommitments, addOption, chooseOption, insertCommitment, mergeOptions, optionSet, otherOptions, removeCommitment, sameCommitment, withRoom } from '../src/commitments';
import { buildIcs } from '../src/ics';
import { defaultPlanRequest, type Commitment } from '../src/plan-types';
import { emptyProfile } from '../src/profile';
import { scoreCatalog } from '../src/scoring';
import { PlanContext, planWeek } from '../src/solver';
import { computeSync, desiredPersonalTime } from '../src/sync';
import { zonedToEpoch } from '../src/time';
import { testWorld } from './helpers';

const w = testWorld();
const DAY = '2026-12-01';
const at = (t: string) => zonedToEpoch(DAY, t, w.tz);
const ev = (id: string, from: string, to: string, placeId: string, kind: Commitment['kind'] = 'event'): Commitment => ({ id, title: `Event ${id}`, start: at(from), end: at(to), placeId, kind });

const plan = (commitments: Commitment[]) => {
  const catalog = normalizeCatalog([], w);
  const scores = scoreCatalog(catalog.sessions, emptyProfile());
  return planWeek(new PlanContext(w, catalog, scores, { ...defaultPlanRequest({ days: [DAY], hotelId: 'mgm-grand' }), commitments }));
};
const planned = (commitments: Commitment[]) => plan(commitments).days[0]!.items.filter((i) => i.kind === 'commitment').map((i) => i.title);

describe('options for one evening', () => {
  it('turns an overlapping event into another option, keeping the planned one as the pick', () => {
    const first = insertCommitment([], ev('A', '18:00', '20:00', 'wynn'));
    const second = insertCommitment(first.commitments, ev('B', '18:30', '21:00', 'venetian', 'party'));
    expect(second.optionOf?.id).toBe('A');
    expect(activeCommitments(second.commitments).map((c) => c.id)).toEqual(['A']);
    expect(otherOptions(second.commitments, 'A').map((c) => c.id)).toEqual(['B']);
    expect(planned(second.commitments)).toEqual(['Event A']);
    expect(plan(second.commitments).conflicts).toEqual([]);
  });

  it('keeps meetings and events that don’t overlap as separate commitments', () => {
    const list = [ev('A', '18:00', '20:00', 'wynn')];
    expect(insertCommitment(list, ev('M', '18:30', '19:00', 'wynn', 'meeting')).optionOf).toBeNull();
    expect(insertCommitment(list, ev('L', '20:30', '22:00', 'wynn')).optionOf).toBeNull();
  });

  it('switches the plan to another option in one step', () => {
    const list = optionSet([ev('A', '18:00', '20:00', 'wynn'), ev('B', '18:30', '21:00', 'venetian'), ev('C', '19:00', '22:00', 'caesars-palace')]);
    expect(planned(list)).toEqual(['Event A']);
    const switched = chooseOption(list, 'C');
    expect(planned(switched)).toEqual(['Event C']);
    expect(otherOptions(switched, 'C').map((c) => c.id)).toEqual(['A', 'B']);
    const day = plan(switched).days[0]!;
    expect(day.items.some((i) => i.kind === 'travel' && i.leg.to === 'caesars-palace')).toBe(true);
  });

  it('hands the slot to the next option when the pick is removed, and dissolves a group of one', () => {
    const list = addOption(addOption([ev('A', '18:00', '20:00', 'wynn')], ev('B', '18:30', '21:00', 'venetian'), 'A'), ev('C', '19:00', '22:00', 'wynn'), 'A');
    const noA = removeCommitment(list, 'A');
    expect(activeCommitments(noA).map((c) => c.id)).toEqual(['B']);
    const onlyC = removeCommitment(noA, 'B');
    expect(onlyC).toEqual([ev('C', '19:00', '22:00', 'wynn')]);
  });

  it('reuses an event already on the plan when making options, instead of copying it', () => {
    const reception = ev('R', '17:45', '19:00', 'venetian');
    const list = [reception, ev('M', '09:00', '10:00', 'wynn', 'meeting')];
    const restated = { ...ev('NEW1', '17:45', '19:00', 'venetian'), title: 'event r' };
    const merged = mergeOptions(list, [{ ...ev('V', '18:00', '21:00', 'venetian'), title: 'An evening with AnyCompany' }, restated], 0);
    expect(merged.map((c) => c.id).sort()).toEqual(['M', 'R', 'V']);
    expect(activeCommitments(merged).map((c) => c.id).sort()).toEqual(['M', 'V']);
    expect(planned(merged)).toEqual(['Event M', 'An evening with AnyCompany']);
    expect(plan(merged).conflicts).toEqual([]);
  });

  it('brings an event’s existing options along when it joins a new slot', () => {
    const list = optionSet([ev('A', '18:00', '20:00', 'wynn'), ev('B', '18:30', '21:00', 'venetian')]);
    const merged = mergeOptions(list, [ev('A', '18:00', '20:00', 'wynn'), ev('C', '19:00', '22:00', 'caesars-palace')], 1);
    expect(otherOptions(merged, 'C').map((c) => c.id)).toEqual(['A', 'B']);
    expect(activeCommitments(merged).map((c) => c.id)).toEqual(['C']);
  });

  it('recognises an event restated with the same name, or a shortened one at the same place', () => {
    const list = [{ ...ev('A', '17:45', '19:00', 'venetian'), title: 'Welcome reception in the Expo' }];
    expect(sameCommitment(list, { title: 'WELCOME  reception in the expo', start: at('18:15'), placeId: 'wynn' })?.id).toBe('A');
    expect(sameCommitment(list, { title: 'Welcome reception', start: at('17:45'), placeId: 'venetian' })?.id).toBe('A');
    expect(sameCommitment(list, { title: 'Welcome reception', start: at('17:45'), placeId: 'wynn' })).toBeNull();
    expect(sameCommitment(list, { title: 'Welcome reception', start: at('21:00'), placeId: 'venetian' })).toBeNull();
  });

  it('keeps two different parties that start together at the same property as two parties', () => {
    const first: Commitment = { ...ev('H', '19:30', '22:30', 'venetian', 'party'), title: 'AnyCompany after-hours party at the Rooftop Bar' };
    const second: Commitment = { ...ev('R', '19:30', '21:30', 'venetian', 'party'), title: 'Example Corp welcome party at Café Lumière' };
    expect(sameCommitment([first], second)).toBeNull();
    const added = insertCommitment([first], second);
    expect(added.optionOf?.id).toBe('H');
    expect(otherOptions(added.commitments, 'H').map((c) => c.title)).toEqual(['Example Corp welcome party at Café Lumière']);
    const merged = mergeOptions([first], [first, second], 0);
    expect(merged.map((c) => [c.id, !!c.standby])).toEqual([
      ['H', false],
      ['R', true],
    ]);
  });

  it('puts the venue in the location, on the official schedule and in the calendar export', () => {
    const party = { ...ev('H', '19:30', '22:30', 'venetian', 'party'), title: 'After-hours party', room: 'Rooftop Bar' };
    const week = plan([party]);
    const opts = { includeTravel: false, includeCommitments: true, includeMeals: false, managedFavorites: [] };
    const [entry] = desiredPersonalTime(week, w, opts);
    expect(entry).toMatchObject({ title: 'After-hours party', location: 'Rooftop Bar, The Venetian' });
    expect(buildIcs(week, normalizeCatalog([], w), w, { demo: false })).toMatch(/LOCATION:Rooftop Bar\\, The Venetian/);

    // An entry written before the venue was known is replaced; one whose location the API didn't echo is left alone.
    const old = { ...entry!, personalTimeId: 'old', location: 'The Venetian' };
    expect(computeSync(week, { reserved: [], favorites: [], personalTime: [old] }, w, opts)).toMatchObject({ personalTimeToDelete: ['old'], unchanged: 0 });
    const { location: _l, ...bare } = { ...entry!, personalTimeId: 'bare' };
    expect(computeSync(week, { reserved: [], favorites: [], personalTime: [bare] }, w, opts)).toMatchObject({ personalTimeToDelete: [], unchanged: 1 });
  });

  it('tidies a venue as typed, and clears it when emptied', () => {
    expect(withRoom(ev('A', '18:00', '20:00', 'wynn'), '  Room   4201, ').room).toBe('Room 4201');
    expect('room' in withRoom({ ...ev('A', '18:00', '20:00', 'wynn'), room: 'X' }, '  ')).toBe(false);
  });

  const events = { includeTravel: false, includeCommitments: true, includeMeals: false, managedFavorites: [] };

  it('writes each option beside the pick, marked as an option', () => {
    const list = optionSet([ev('A', '18:00', '20:00', 'wynn'), { ...ev('B', '18:30', '21:00', 'venetian'), room: 'Rooftop Bar' }]);
    const entries = desiredPersonalTime(plan(list), w, events);
    expect(entries.map((e) => e.title)).toEqual(['Event A', 'Option: Event B']);
    expect(entries[0]!.description).toMatch(/Other options: Event B \(6:30pm, Rooftop Bar, The Venetian\)/);
    expect(entries[1]).toMatchObject({ startDateTime: '2026-12-01T18:30:00', endDateTime: '2026-12-01T21:00:00', location: 'Rooftop Bar, The Venetian' });
    expect(entries[1]!.description).toBe('(auto:Invent) One of your options for this time. Your plan goes to Event A. Switch in auto:Invent.');
    // Travel is only for the pick, and events left out of a write leave their options out too.
    const withTravel = desiredPersonalTime(plan(list), w, { ...events, includeTravel: true });
    expect(withTravel.filter((e) => /The Venetian$/.test(e.title))).toEqual([]);
    expect(desiredPersonalTime(plan(list), w, { ...events, includeCommitments: false })).toEqual([]);
  });

  it('writes something set aside for a clash as an option too, and nothing for a day that isn’t planned', () => {
    const aside = { ...ev('M', '13:00', '13:30', 'wynn', 'meeting'), standby: true };
    const entries = desiredPersonalTime(plan([ev('A', '18:00', '20:00', 'wynn'), aside]), w, events);
    expect(entries.map((e) => e.title)).toEqual(['Event A', 'Option: Event M']);
    expect(entries[1]!.description).toBe('(auto:Invent) Set aside for something else you hold at this time. Switch in auto:Invent.');
    const otherDay = { ...aside, start: zonedToEpoch('2026-12-03', '13:00', w.tz), end: zonedToEpoch('2026-12-03', '13:30', w.tz) };
    expect(desiredPersonalTime(plan([ev('A', '18:00', '20:00', 'wynn'), otherDay]), w, events).map((e) => e.title)).toEqual(['Event A']);
  });

  it('after a switch, a write re-labels both entries and leaves everything else alone', () => {
    const list = optionSet([ev('A', '18:00', '20:00', 'wynn'), ev('B', '18:30', '21:00', 'venetian')]);
    const onSchedule = desiredPersonalTime(plan(list), w, events).map((e, n) => ({ ...e, personalTimeId: `pt-${n}` }));
    const mine = { personalTimeId: 'mine', title: 'Option: Event A', description: 'my own note', startDateTime: '2026-12-01T18:00:00', endDateTime: '2026-12-01T20:00:00' };
    const schedule = { reserved: [], favorites: [], personalTime: [...onSchedule, mine] };
    expect(computeSync(plan(list), schedule, w, events)).toMatchObject({ personalTimeToCreate: [], personalTimeToDelete: [], unchanged: 2 });
    const switched = computeSync(plan(chooseOption(list, 'B')), schedule, w, events);
    expect(switched.personalTimeToCreate.map((e) => e.title).sort()).toEqual(['Event B', 'Option: Event A']);
    // Only its own two entries come off; the attendee's own entry with the same name stays.
    expect(switched.personalTimeToDelete.sort()).toEqual(['pt-0', 'pt-1']);
  });
});
