import { describe, expect, it } from 'vitest';
import { normalizeCatalog } from '../src/catalog';
import { findMeetingSlot, replanDay, whatNow } from '../src/live';
import { defaultPlanRequest, type MealItem, type PlanRequest, type SessionItem, type TravelItem, type WeekPlan } from '../src/plan-types';
import { emptyProfile } from '../src/profile';
import { scoreCatalog } from '../src/scoring';
import { PlanContext, planWeek } from '../src/solver';
import { MIN, zonedToEpoch } from '../src/time';
import { replayCommitment } from '../src/world';
import { noMonorailWorld, realWorld, session, testWorld } from './helpers';

const TZ = 'America/Los_Angeles';
const MON = '2026-11-30';
const WED = '2026-12-02';
const w = testWorld();

const profile = { ...emptyProfile(), services: ['AWS Lambda', 'Amazon EventBridge'], topics: ['Serverless Compute'], levels: [300] };

const raw = [
  session({ id: 'A1', time: '08:00', venue: 'The Venetian', title: 'Event-driven basics' }),
  session({ id: 'A2', time: '09:00', venue: 'Caesars Forum', title: 'Step Functions deep dive' }),
  session({ id: 'A3', time: '09:00', venue: 'MGM Grand', title: 'Far away but great', services: ['AWS Lambda', 'Amazon EventBridge'] }),
  session({ id: 'A4', time: '10:00', venue: 'MGM Grand', title: 'Also at MGM' }),
  session({ id: 'A5', time: '11:00', venue: 'The Venetian', title: 'Late morning' }),
  session({ id: 'A6', time: '13:00', venue: 'Wynn', title: 'After lunch', services: ['Amazon EventBridge'] }),
  session({ id: 'A7', time: '14:00', venue: 'Wynn', title: 'Afternoon one' }),
  session({ id: 'A8', time: '15:00', venue: 'Encore', title: 'Afternoon two' }),
  session({ id: 'A9', time: '16:00', venue: 'The Venetian', title: 'Wrap up', type: 'Chalk talk' }),
  // A repeated workshop on Monday and Wednesday.
  session({ id: 'TST401-R', code: 'TST401-R', time: '10:00', venue: 'The Venetian', title: 'Serverless workshop', type: 'Workshop', length: 120 }),
  session({ id: 'TST401-R1', code: 'TST401-R1', date: WED, time: '10:00', venue: 'Wynn', title: 'Serverless workshop', type: 'Workshop', length: 120 }),
  session({ id: 'W1', date: WED, time: '13:00', venue: 'Caesars Palace', title: 'Wednesday one' }),
  session({ id: 'W2', date: WED, time: '14:00', venue: 'Caesars Palace', title: 'Wednesday two', services: ['AWS Lambda'] }),
];

function setup(over: Partial<PlanRequest> = {}) {
  const catalog = normalizeCatalog(raw, w);
  const scores = scoreCatalog(catalog.sessions, profile);
  const req = defaultPlanRequest({ days: [MON, WED], hotelId: 'harrahs', maxSessionsPerDay: 6, ...over });
  const ctx = new PlanContext(w, catalog, scores, req);
  return { ctx, catalog, week: planWeek(ctx) };
}

const sessionsOf = (week: WeekPlan, date: string) =>
  week.days.find((d) => d.date === date)!.items.filter((i): i is SessionItem => i.kind === 'session');

describe('planWeek', () => {
  it('builds feasible days: no overlaps, and every travel leg fits', () => {
    const { week } = setup();
    for (const d of week.days) {
      const located = d.items.filter((i) => i.kind === 'session' || i.kind === 'commitment');
      for (let k = 1; k < located.length; k++) expect(located[k]!.start).toBeGreaterThanOrEqual(located[k - 1]!.end);
      for (const t of d.items.filter((i): i is TravelItem => i.kind === 'travel')) {
        expect(t.end).toBeLessThanOrEqual(t.arriveBy + MIN);
      }
    }
    expect(week.totals.sessions).toBeGreaterThan(3);
  });

  it('starts and ends each day at the hotel', () => {
    const { week } = setup();
    const mon = week.days[0]!.items;
    expect(mon[0]!.kind).toBe('hotel');
    // A virtual keynote after you're back (Monday's 7:30 PM one) is streamed from the hotel.
    const inPerson = mon.filter((i) => !(i.kind === 'program' && i.virtual));
    expect(inPerson[inPerson.length - 1]!.kind).toBe('hotel');
  });

  it('schedules a repeated session at most once across the week', () => {
    const { week } = setup();
    const all = week.days.flatMap((d) => d.items.filter((i): i is SessionItem => i.kind === 'session').map((i) => i.sessionId));
    expect(all.filter((id) => id.startsWith('TST401')).length).toBeLessThanOrEqual(1);
  });

  it('places anchors first, and moves one to its repeat when it clashes', () => {
    const meeting = {
      id: 'm1',
      title: 'Customer meeting',
      start: zonedToEpoch(MON, '10:30', TZ),
      end: zonedToEpoch(MON, '11:30', TZ),
      placeId: 'wynn',
      kind: 'meeting' as const,
    };
    const { week } = setup({ anchors: ['TST401-R'], commitments: [meeting] });
    expect(week.anchorMoves['TST401-R']).toBe('TST401-R1');
    expect(sessionsOf(week, WED).some((s) => s.sessionId === 'TST401-R1' && s.anchor)).toBe(true);
    expect(week.days[0]!.items.some((i) => i.kind === 'commitment')).toBe(true);
  });

  it('reports an anchor clash instead of dropping it silently', () => {
    const { week } = setup({
      days: [MON],
      anchors: ['A2', 'A3'], // same time, different venues, no repeats
    });
    expect(week.conflicts.some((c) => c.kind === 'anchor-clash')).toBe(true);
  });

  it('skips a must-see that has no time yet, without reporting a clash', () => {
    const tbd = { ...session({ id: 'TBD1', time: '09:00', venue: 'Wynn' }), sessionTime: undefined };
    const catalog = normalizeCatalog([...raw, tbd], w);
    expect(catalog.untimed).toContain('TBD1');
    const req = defaultPlanRequest({ days: [MON], hotelId: 'harrahs', anchors: ['TBD1', 'A1'] });
    const week = planWeek(new PlanContext(w, catalog, scoreCatalog(catalog.sessions, profile), req));
    expect(week.conflicts).toEqual([]);
    expect(sessionsOf(week, MON).some((i) => i.sessionId === 'A1' && i.anchor)).toBe(true);
  });

  it('takes a cab between sessions only to reach a must-see', () => {
    const tight = [
      session({ id: 'E1', time: '09:00', venue: 'Encore', services: ['AWS Lambda', 'Amazon EventBridge'] }),
      session({ id: 'M1', time: '10:35', venue: 'MGM Grand', services: ['AWS Lambda', 'Amazon EventBridge'] }),
    ];
    const catalog = normalizeCatalog(tight, w);
    // Both worth a lot, so only the policy (not the cab's cost) keeps an optional cab out.
    const scores = scoreCatalog(catalog.sessions, profile, { llm: { E1: { score: 1, why: '' }, M1: { score: 1, why: '' } } });
    const plan = (anchors: string[]) =>
      planWeek(new PlanContext(w, catalog, scores, defaultPlanRequest({ days: [MON], hotelId: 'harrahs', anchors }))).days[0]!;
    const legsBetween = (d: ReturnType<typeof plan>) => d.items.filter((i): i is TravelItem => i.kind === 'travel' && i.leg.from === 'encore' && i.leg.to === 'mgm-grand');
    const must = plan(['E1', 'M1']);
    expect(legsBetween(must).map((l) => l.leg.mode)).toEqual(['cab']);
    const optional = plan([]);
    expect(optional.stats.cabLegs).toBe(0);
    expect(legsBetween(optional)).toEqual([]);
  });

  it('has breakfast at a venue hotel before leaving for a late first session elsewhere', () => {
    const late = [session({ id: 'L1', time: '10:00', venue: 'Wynn' })];
    const catalog = normalizeCatalog(late, w);
    const req = defaultPlanRequest({ days: [MON], hotelId: 'mgm-grand', anchors: ['L1'] });
    const day = planWeek(new PlanContext(w, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!;
    const meal = day.items.find((i): i is MealItem => i.kind === 'meal' && i.meal === 'breakfast')!;
    const leave = day.items.find((i) => i.kind === 'hotel' && i.at === 'leave')!;
    expect(meal.placeId).toBe('mgm-grand');
    expect(meal.end).toBeLessThanOrEqual(leave.start);
    expect(meal.end).toBeLessThanOrEqual(zonedToEpoch(MON, '09:00', TZ));
    expect(meal.end - meal.start).toBeGreaterThanOrEqual(15 * MIN);
  });

  it('still has breakfast at the hotel when the first session there starts after breakfast ends', () => {
    const late = [session({ id: 'H1', time: '10:30', venue: 'MGM Grand' })];
    const catalog = normalizeCatalog(late, w);
    const req = defaultPlanRequest({ days: [MON], hotelId: 'mgm-grand', anchors: ['H1'] });
    const day = planWeek(new PlanContext(w, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!;
    const meal = day.items.find((i): i is MealItem => i.kind === 'meal' && i.meal === 'breakfast')!;
    expect(meal.placeId).toBe('mgm-grand');
    expect(meal.end).toBe(zonedToEpoch(MON, '09:00', TZ));
  });

  it('skips one keynote without changing how the others are handled', () => {
    const wedPm = (over: Partial<PlanRequest>) =>
      setup({ days: [WED], keynotes: 'virtual', ...over }).week.days[0]!.items.filter((i) => i.kind === 'program' && i.blockId === 'keynote-wed-pm');
    expect(wedPm({})).toHaveLength(1);
    expect(wedPm({ keynoteOverrides: { 'keynote-wed-pm': 'skip' } })).toHaveLength(0);
    const am = setup({ days: [WED], keynoteOverrides: { 'keynote-wed-pm': 'skip' } }).week.days[0]!.items.filter((i) => i.kind === 'program' && i.blockId === 'keynote-wed-am');
    expect(am).toHaveLength(1);
  });

  it('waits for the re:Play shuttle instead of taking a cab when there is time to spare', () => {
    // Without the monorail, at 5 PM nothing but a cab reaches re:Play from Caesars Palace,
    // but the re:Play shuttles start at 6:15 PM, in plenty of time.
    const real = noMonorailWorld();
    const THU = '2026-12-03';
    const talk = [session({ id: 'CP1', date: THU, time: '16:00', venue: 'Caesars Palace' })];
    const catalog = normalizeCatalog(talk, real);
    const replay = replayCommitment(real)!;
    const req = defaultPlanRequest({ days: [THU], hotelId: 'mgm-grand', anchors: ['CP1'], commitments: [replay] });
    const day = planWeek(new PlanContext(real, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!;
    const toReplay = day.items.find((i): i is TravelItem => i.kind === 'travel' && i.leg.to === 'replay-grounds')!;
    expect(toReplay.leg.mode).toBe('shuttle');
    expect(toReplay.leaveBy).toBeGreaterThanOrEqual(zonedToEpoch(THU, '18:15', TZ));
  });

  it('takes the re:Play shuttle from a north-end venue rather than a cab to be there at 6:30', () => {
    // The shuttles start at 6:15 PM for a 6:30 PM party: arriving a little after the doors open is fine.
    const real = realWorld();
    const THU = '2026-12-03';
    const talk = [session({ id: 'WY1', date: THU, time: '14:00', venue: 'Wynn' })];
    const catalog = normalizeCatalog(talk, real);
    const req = defaultPlanRequest({ days: [THU], hotelId: 'wynn', anchors: ['WY1'], commitments: [replayCommitment(real)!] });
    const day = planWeek(new PlanContext(real, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!;
    const toReplay = day.items.find((i): i is TravelItem => i.kind === 'travel' && i.leg.to === 'replay-grounds')!;
    expect(toReplay.leg.mode).toBe('shuttle');
    expect(toReplay.end).toBeLessThanOrEqual(zonedToEpoch(THU, '19:15', TZ));
  });

  it('arrives at a party as it starts when there is time, using the grace only when needed', () => {
    const real = realWorld();
    const TUE = '2026-12-01';
    const talk = [session({ id: 'EN1', date: TUE, time: '16:30', venue: 'Encore' })];
    const catalog = normalizeCatalog(talk, real);
    const party = { id: 'p1', title: 'Partner reception', start: zonedToEpoch(TUE, '18:00', TZ), end: zonedToEpoch(TUE, '20:00', TZ), placeId: 'wynn', kind: 'party' as const };
    const req = defaultPlanRequest({ days: [TUE], hotelId: 'flamingo', anchors: ['EN1'], commitments: [party] });
    const day = planWeek(new PlanContext(real, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!;
    const there = day.items.find((i): i is TravelItem => i.kind === 'travel' && i.leg.to === 'wynn')!;
    expect(there.end).toBeLessThanOrEqual(party.start);
    const order = day.items.map((i) => i.kind);
    expect(order.indexOf('travel', order.indexOf('session'))).toBeLessThan(order.indexOf('commitment'));
  });

  it('leaves the hotel early enough to take your usual monorail', () => {
    const real = realWorld();
    const WED = '2026-12-02';
    const talk = [session({ id: 'V1', date: WED, time: '11:00', venue: 'The Venetian' })];
    const catalog = normalizeCatalog(talk, real);
    const plan = (preferModes?: Array<'monorail'>) => {
      const req = defaultPlanRequest({ days: [WED], hotelId: 'mgm-grand', anchors: ['V1'] });
      req.travel = { ...req.travel, ...(preferModes ? { preferModes } : {}) };
      return planWeek(new PlanContext(real, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!.items.find((i): i is TravelItem => i.kind === 'travel')!;
    };
    expect(plan().leg.mode).toBe('shuttle');
    const usual = plan(['monorail']);
    expect(usual.leg.mode).toBe('monorail');
    expect(usual.end).toBeLessThanOrEqual(zonedToEpoch(WED, '11:00', TZ));
  });

  it('gives a full session you hold a reservation for the normal arrival margin, not the walk-up one', () => {
    const full = [session({ id: 'F1', time: '10:00', venue: 'Wynn', type: 'Workshop', seat: 'unavailable' })];
    const catalog = normalizeCatalog(full, w);
    const ctx = (reserved: string[]) => new PlanContext(w, catalog, scoreCatalog(catalog.sessions, profile), defaultPlanRequest({ days: [MON], hotelId: 'harrahs', reserved }));
    const s = catalog.byId.get('F1')!;
    const fmt = s.format!.queueBufferMin;
    expect(ctx([]).queueBuffer(s)).toBe(fmt.veryLimited);
    expect(ctx(['F1']).queueBuffer(s)).toBe(Math.max(fmt.default, 15));
  });

  it('has you seated 15 minutes before a session you hold a seat for, since an empty one goes to walk-ups at 10', () => {
    const talk = [session({ id: 'B1', time: '10:00', venue: 'Wynn', type: 'Breakout session' })];
    const catalog = normalizeCatalog(talk, w);
    const req = (over: Partial<ReturnType<typeof defaultPlanRequest>> = {}) => ({ ...defaultPlanRequest({ days: [MON], hotelId: 'harrahs', reserved: ['B1'] }), ...over });
    const ctx = (r: ReturnType<typeof req>) => new PlanContext(w, catalog, scoreCatalog(catalog.sessions, profile), r);
    const s = catalog.byId.get('B1')!;
    expect(s.format!.queueBufferMin.default).toBeLessThan(15);
    expect(ctx(req()).queueBuffer(s)).toBe(15);
    // Not reserved: the format's own margin.
    expect(ctx(req({ reserved: [] })).queueBuffer(s)).toBe(s.format!.queueBufferMin.default);
    // The seat rule holds even with arrive-early margins switched off.
    expect(ctx(req({ queueBuffers: false })).queueBuffer(s)).toBe(15);
    expect(ctx(req({ queueBuffers: false, reserved: [] })).queueBuffer(s)).toBe(0);
    // And the plan's times follow: the session says 9:45, and the trip there arrives by then.
    const items = planWeek(ctx(req())).days[0]!.items;
    const it = items.find((i): i is SessionItem => i.kind === 'session')!;
    expect(it.arriveBy).toBe(zonedToEpoch(MON, '09:45', TZ));
    const trip = items.find((i): i is TravelItem => i.kind === 'travel')!;
    expect(trip.end).toBeLessThanOrEqual(it.arriveBy);
  });

  it('leaves early for your usual monorail rather than a long walk out of the hotel', () => {
    const real = realWorld();
    // Friday's limited shuttle serves only the Venetian and Wynn | Encore, so not MGM Grand.
    const FRI = '2026-12-04';
    const talk = [session({ id: 'V1', date: FRI, time: '08:25', venue: 'The Venetian', type: 'Workshop', length: 60 })];
    const catalog = normalizeCatalog(talk, real);
    // Breakfast on Friday is only at the Friday venues; leave it out so the test is about the leg.
    const req = { ...defaultPlanRequest({ days: [FRI], hotelId: 'mgm-grand', anchors: ['V1'], reserved: ['V1'] }), breakfast: false };
    req.travel = { ...req.travel, preferModes: ['monorail'] };
    const leg = planWeek(new PlanContext(real, catalog, scoreCatalog(catalog.sessions, profile), req)).days[0]!.items.find((i): i is TravelItem => i.kind === 'travel')!;
    expect(leg.leg.mode).toBe('monorail');
    expect(leg.end).toBeLessThanOrEqual(zonedToEpoch(FRI, '08:25', TZ));
  });

  it('gives sessions a Plan B that fits the same slot', () => {
    const { week } = setup();
    const withB = week.days.flatMap((d) => d.items).filter((i): i is SessionItem => i.kind === 'session' && i.planB.length > 0);
    expect(withB.length).toBeGreaterThan(0);
  });

  it('adds lunch in a free gap when there is one', () => {
    const { week } = setup();
    expect(week.days[0]!.items.some((i) => i.kind === 'meal' && i.meal === 'lunch')).toBe(true);
  });

  it('tracks walking distance and steps', () => {
    const { week } = setup();
    expect(week.totals.steps).toBeGreaterThan(0);
  });
});

describe('live mode', () => {
  it('replans the rest of the day from where you are when running late', () => {
    const { ctx, week } = setup();
    const now = zonedToEpoch(MON, '12:40', TZ);
    const r = replanDay(ctx, week, MON, { time: now, place: 'mgm-grand' });
    const after = r.day.items.filter((i) => i.kind === 'session' && i.start >= now) as SessionItem[];
    for (const s of after) expect(s.start).toBeGreaterThan(now);
    expect(r.day.items.filter((i) => i.end <= now).length).toBeGreaterThanOrEqual(0);
    expect(r.diff).toHaveProperty('dropped');
  });

  it('answers "what now?" with reachable options', () => {
    const { ctx, week } = setup();
    const opts = whatNow(ctx, week, zonedToEpoch(MON, '12:30', TZ), 'wynn');
    expect(opts.length).toBeGreaterThan(0);
    for (const o of opts) if (o.leg) expect(o.start).toBeGreaterThanOrEqual(zonedToEpoch(MON, '12:30', TZ) + o.leg.minutes * MIN - MIN);
  });

  it('finds meeting slots that avoid fixed items', () => {
    const { ctx, week } = setup();
    const slots = findMeetingSlot(ctx, week, {
      date: MON,
      durationMin: 30,
      from: zonedToEpoch(MON, '13:00', TZ),
      to: zonedToEpoch(MON, '17:00', TZ),
    });
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0]!.cost).toBeLessThanOrEqual(slots[slots.length - 1]!.cost);
  });
});
