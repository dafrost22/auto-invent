import { describe, expect, it } from 'vitest';
import { normalizeCatalog } from '../src/catalog';
import { dedupeCommitments, insertCommitment, removeCommitment } from '../src/commitments';
import { alternativesFor, commitmentRef, pickFixed, restoreOrphans } from '../src/picks';
import { defaultPlanRequest, type Commitment, type PlanRequest, type SessionItem, type WeekPlan } from '../src/plan-types';
import { emptyProfile } from '../src/profile';
import { scoreCatalog } from '../src/scoring';
import { PlanContext, fixedChangeDays, planWeek, replanFrom } from '../src/solver';
import { computeSync } from '../src/sync';
import { zonedToEpoch } from '../src/time';
import { session, testWorld } from './helpers';

const w = testWorld();
const MON = '2026-11-30';
const TUE = '2026-12-01';
const at = (d: string, t: string) => zonedToEpoch(d, t, w.tz);
const cm = (id: string, d: string, from: string, to: string, placeId: string, kind: Commitment['kind'] = 'event'): Commitment => ({ id, title: `Event ${id}`, start: at(d, from), end: at(d, to), placeId, kind });

const raw = [
  session({ id: 'M1', date: MON, time: '10:00', venue: 'Venetian', services: ['AWS Lambda'] }),
  session({ id: 'M2', date: MON, time: '13:00', venue: 'Venetian', services: ['AWS Lambda'] }),
  session({ id: 'T1', date: TUE, time: '12:00', venue: 'Venetian', services: ['AWS Lambda'] }),
  session({ id: 'T2', date: TUE, time: '12:00', venue: 'Venetian', services: ['Amazon S3'] }),
  session({ id: 'HELD', date: TUE, time: '14:00', venue: 'Wynn', services: ['AWS Lambda'] }),
];
const catalog = normalizeCatalog(raw, w);
const lambda = scoreCatalog(catalog.sessions, { ...emptyProfile(), services: ['AWS Lambda'] });
const s3 = scoreCatalog(catalog.sessions, { ...emptyProfile(), services: ['Amazon S3'] });
const base = (over: Partial<PlanRequest> = {}): PlanRequest => ({ ...defaultPlanRequest({ days: [MON, TUE], hotelId: 'venetian' }), ...over });
const ids = (week: WeekPlan, date: string) => week.days.find((d) => d.date === date)!.items.filter((i): i is SessionItem => i.kind === 'session').map((i) => i.sessionId);
const fixedTitles = (week: WeekPlan, date: string) =>
  week.days.find((d) => d.date === date)!.items.flatMap((i) => (i.kind === 'commitment' ? [i.title] : i.kind === 'session' && (i.reserved || i.anchor) ? [i.sessionId] : []));

describe('a change to one day', () => {
  it('re-plans only that day, even when the rest of the week would now come out differently', () => {
    const req = base();
    const before = planWeek(new PlanContext(w, catalog, lambda, req));
    expect(ids(before, TUE)).toContain('T1');
    // Interests have drifted since the plan was made: a full re-plan would now swap Tuesday's noon session.
    expect(ids(planWeek(new PlanContext(w, catalog, s3, req)), TUE)).toContain('T2');

    const next = { ...req, commitments: [cm('DINNER', MON, '18:30', '21:00', 'wynn')] };
    const after = replanFrom(new PlanContext(w, catalog, s3, next), before, req);
    expect(after.days.find((d) => d.date === TUE)).toBe(before.days.find((d) => d.date === TUE));
    expect(after.days.find((d) => d.date === MON)!.items.some((i) => i.kind === 'commitment' && i.title === 'Event DINNER')).toBe(true);
    // Monday keeps the sessions it had: the dinner displaces nothing.
    expect(ids(after, MON)).toEqual(ids(before, MON));
  });

  it('knows which days a change to the fixed items touches, and when a full re-plan is needed', () => {
    const req = base({ commitments: [cm('A', MON, '18:00', '20:00', 'wynn')] });
    expect(fixedChangeDays(req, { ...req, commitments: [...req.commitments, cm('B', TUE, '18:00', '20:00', 'wynn')] }, catalog, w.tz)).toEqual([TUE]);
    expect(fixedChangeDays(req, { ...req, commitments: insertCommitment(req.commitments, cm('B', MON, '18:15', '20:30', 'caesars-palace')).commitments }, catalog, w.tz)).toEqual([]);
    expect(fixedChangeDays(req, { ...req, sidelined: ['HELD'] }, catalog, w.tz)).toEqual([TUE]);
    expect(fixedChangeDays(req, { ...req, anchors: ['T2'] }, catalog, w.tz)).toBeNull();
  });
});

describe('choosing between things that clash', () => {
  const briefing = cm('BRIEFING', TUE, '14:00', '15:00', 'caesars-forum');
  const req = base({ reserved: ['HELD'], commitments: [briefing] });
  const plan = (r: PlanRequest, prev: WeekPlan | null = null, from: PlanRequest | null = null) => replanFrom(new PlanContext(w, catalog, lambda, r), prev, from);

  it('keeps both, plans one, and offers the other beside it', () => {
    const week = plan(req);
    expect(fixedTitles(week, TUE)).toEqual(['HELD']);
    expect(week.conflicts).toEqual([expect.objectContaining({ date: TUE, kept: 'HELD', dropped: 'cm:BRIEFING' })]);
    const held = catalog.byId.get('HELD')!;
    expect(alternativesFor(req, week, catalog, { ref: 'HELD', start: held.start, end: held.end })).toEqual([
      expect.objectContaining({ ref: 'cm:BRIEFING', kind: 'commitment', title: 'Event BRIEFING', source: 'clash' }),
    ]);
  });

  it('routes the plan to whichever the attendee picks, and never gives up the seat', () => {
    const week = plan(req);
    const picked = pickFixed(req, week, catalog, commitmentRef('BRIEFING'));
    expect(picked.sidelined).toEqual(['HELD']);
    expect(picked.reserved).toEqual(['HELD']);
    const after = plan(picked, week, req);
    expect(fixedTitles(after, TUE)).toEqual(['Event BRIEFING']);
    expect(after.conflicts).toEqual([]);
    expect(after.days.find((d) => d.date === TUE)!.items.some((i) => i.kind === 'travel' && i.leg.to === 'wynn')).toBe(false);
    expect(alternativesFor(picked, after, catalog, { ref: 'cm:BRIEFING', start: briefing.start, end: briefing.end })).toEqual([
      expect.objectContaining({ ref: 'HELD', kind: 'session', reserved: true, source: 'set-aside' }),
    ]);
    // Monday is untouched by a Tuesday choice.
    expect(after.days.find((d) => d.date === MON)).toBe(week.days.find((d) => d.date === MON));

    // And back again.
    const back = pickFixed(picked, after, catalog, 'HELD');
    expect(back.sidelined).toEqual([]);
    const again = plan(back, after, picked);
    expect(fixedTitles(again, TUE)).toEqual(['HELD']);
    expect(again.conflicts).toEqual([]);
    const held = catalog.byId.get('HELD')!;
    expect(alternativesFor(back, again, catalog, { ref: 'HELD', start: held.start, end: held.end })).toEqual([
      expect.objectContaining({ ref: 'cm:BRIEFING', source: 'set-aside' }),
    ]);
  });

  it('brings a set-aside session back when what it gave way to is removed', () => {
    const picked = pickFixed(req, plan(req), catalog, commitmentRef('BRIEFING'));
    const removed = restoreOrphans({ ...picked, commitments: removeCommitment(picked.commitments, 'BRIEFING') }, catalog);
    expect(removed.sidelined).toEqual([]);
    expect(fixedTitles(plan(removed), TUE)).toEqual(['HELD']);
  });

  it('keeps a set-aside must-see as a favorite when syncing', () => {
    const mustSee = base({ anchors: ['HELD'], commitments: [briefing] });
    const picked = pickFixed(mustSee, plan(mustSee), catalog, commitmentRef('BRIEFING'));
    expect(picked.sidelined).toEqual(['HELD']);
    const sync = computeSync(plan(picked), { reserved: [], favorites: ['HELD'], personalTime: [] }, w, { includeTravel: false, includeCommitments: false, includeMeals: false, managedFavorites: ['HELD'] });
    expect(sync.staleFavorites).toEqual([]);
  });

  it('folds a restated copy of an event into the one already there', () => {
    const a = cm('A', MON, '17:45', '19:00', 'wynn');
    const merged = dedupeCommitments([a, { ...a, id: 'COPY', group: 'g', standby: true }, { ...cm('B', MON, '18:00', '21:00', 'wynn'), group: 'g' }]);
    expect(merged.map((c) => [c.id, c.group, !!c.standby])).toEqual([
      ['A', 'g', true],
      ['B', 'g', false],
    ]);
  });
});
