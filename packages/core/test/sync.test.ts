import { describe, expect, it } from 'vitest';
import { normalizeCatalog } from '../src/catalog';
import { buildIcs } from '../src/ics';
import { defaultPlanRequest } from '../src/plan-types';
import { emptyProfile } from '../src/profile';
import { scoreCatalog } from '../src/scoring';
import { PlanContext, planWeek } from '../src/solver';
import { CONTINUED_SUFFIX, PERSONAL_TIME_LIMITS, PERSONAL_TIME_MIN_MINUTES, SYNC_MARKER, computeSync, desiredPersonalTime, isSyncEntry, personalTimeEntries } from '../src/sync';
import { zonedToEpoch } from '../src/time';
import { session, testWorld } from './helpers';

const w = testWorld();
const raw = [
  session({ id: 'X1', time: '09:00', venue: 'MGM Grand' }),
  session({ id: 'X2', time: '11:00', venue: 'The Venetian' }),
  session({ id: 'X3', time: '14:00', venue: 'Wynn' }),
];

function week() {
  const catalog = normalizeCatalog(raw, w);
  const scores = scoreCatalog(catalog.sessions, { ...emptyProfile(), services: ['AWS Lambda'] });
  const ctx = new PlanContext(w, catalog, scores, defaultPlanRequest({ days: ['2026-11-30'], hotelId: 'harrahs' }));
  return { catalog, week: planWeek(ctx) };
}

const opts = { includeTravel: true, includeCommitments: true, includeMeals: false, managedFavorites: [] };

describe('sync to the official schedule', () => {
  it('writes travel legs as personal time in the API format, on 5-minute boundaries', () => {
    const entries = desiredPersonalTime(week().week, w, opts);
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(e.startDateTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00$/);
      expect(Number(e.startDateTime.slice(14, 16)) % 5).toBe(0);
      expect(Number(e.endDateTime.slice(14, 16)) % 5).toBe(0);
      expect(e.description.startsWith(SYNC_MARKER)).toBe(true);
      expect(e.title).toMatch(/ to /);
    }
  });

  it('only touches entries auto:Invent owns', () => {
    const { week: plan } = week();
    const desired = desiredPersonalTime(plan, w, opts);
    const first = desired[0]!;
    const schedule = {
      reserved: [],
      favorites: ['X1'],
      personalTime: [
        { personalTimeId: 'mine', title: 'Dinner with friends', description: 'personal', startDateTime: '2026-11-30T19:00:00', endDateTime: '2026-11-30T21:00:00' },
        { personalTimeId: 'ours-ok', ...first },
        { personalTimeId: 'ours-stale', title: 'Walk to Nowhere', description: `${SYNC_MARKER} old`, startDateTime: '2026-11-30T12:00:00', endDateTime: '2026-11-30T12:15:00' },
      ],
    };
    const s = computeSync(plan, schedule, w, opts);
    expect(s.personalTimeToDelete).toEqual(['ours-stale']);
    expect(s.personalTimeToCreate.length).toBe(desired.length - 1);
    expect(s.unchanged).toBe(1);
    expect(s.favoritesToAdd).not.toContain('X1');
  });

  it('leaves favorites alone when asked to write travel and events only', () => {
    const { week: plan } = week();
    const schedule = { reserved: [], favorites: ['GONE', 'MINE'], personalTime: [] };
    const all = computeSync(plan, schedule, w, { ...opts, managedFavorites: ['GONE'] });
    // A favorite auto:Invent added, whose session has left the plan, is offered for review; the attendee's own never is.
    expect(all.staleFavorites).toEqual(['GONE']);
    expect(all.favoritesToAdd.length).toBeGreaterThan(0);
    const blocksOnly = computeSync(plan, schedule, w, { ...opts, managedFavorites: ['GONE'], favorites: false });
    expect(blocksOnly.favoritesToAdd).toEqual([]);
    expect(blocksOnly.staleFavorites).toEqual([]);
    expect(blocksOnly.personalTimeToCreate).toEqual(all.personalTimeToCreate);
  });

  it('leaves personal time alone in a favorites-only sync', () => {
    const { week: plan } = week();
    const first = desiredPersonalTime(plan, w, opts)[0]!;
    const schedule = { reserved: [], favorites: [], personalTime: [{ personalTimeId: 'ours', ...first }] };
    const s = computeSync(plan, schedule, w, { ...opts, includeTravel: false, includeCommitments: false, personalTime: false });
    expect(s.personalTimeToDelete).toEqual([]);
    expect(s.personalTimeToCreate).toEqual([]);
    expect(s.favoritesToAdd.length).toBeGreaterThan(0);
  });

  it('always favorites must-sees, including ones the plan could not place', () => {
    const { week: plan } = week();
    const withTbd = { ...plan, request: { ...plan.request, anchors: ['TBD1'] } };
    const sync = computeSync(withTbd, { reserved: [], favorites: [], personalTime: [] }, w, { ...opts, managedFavorites: ['TBD1'] });
    expect(sync.favoritesToAdd).toContain('TBD1');
    expect(sync.staleFavorites).not.toContain('TBD1');
  });

  it('keeps extra favorites, and drops backups from favorites when they are left out', () => {
    const { week: plan } = week();
    const withExtra = { ...plan, request: { ...plan.request, extraFavorites: ['INTEREST1'] } };
    const backup = 'OLD-BACKUP';
    const sync = computeSync(withExtra, { reserved: [], favorites: ['INTEREST1', backup], personalTime: [] }, w, { ...opts, managedFavorites: ['INTEREST1', backup] });
    expect(sync.staleFavorites).toEqual([backup]);
    expect(sync.favoritesToAdd).not.toContain('INTEREST1');
  });

  it('exports a calendar, marking demo exports as dummy data', () => {
    const { catalog, week: plan } = week();
    const ics = buildIcs(plan, catalog, w, { demo: true });
    expect(ics).toMatch(/BEGIN:VCALENDAR/);
    expect(ics).toMatch(/X-WR-CALNAME:\[DEMO\]/);
    expect(ics).toMatch(/dummy data/);
  });
});

describe('personal-time entries', () => {
  const tz = w.tz;
  const at = (date: string, hhmm: string) => zonedToEpoch(date, hhmm, tz);

  it('writes event-local times, rounded out to 5 minutes', () => {
    const [e] = personalTimeEntries(at('2026-12-01', '13:37'), at('2026-12-01', '13:52'), { title: 'Walk to Wynn' }, tz);
    expect(e).toMatchObject({ startDateTime: '2026-12-01T13:35:00', endDateTime: '2026-12-01T13:55:00', title: 'Walk to Wynn' });
    expect(e!.description).toBe(SYNC_MARKER);
  });

  it('splits a block at local midnight (the trip back from re:Play)', () => {
    const parts = personalTimeEntries(at('2026-12-03', '23:40'), at('2026-12-04', '00:25'), { title: 'Shuttle to Harrah’s', location: 'Harrah’s' }, tz);
    expect(parts.map((p) => [p.startDateTime, p.endDateTime, p.title])).toEqual([
      ['2026-12-03T23:40:00', '2026-12-03T23:55:00', 'Shuttle to Harrah’s'],
      ['2026-12-04T00:00:00', '2026-12-04T00:25:00', `Shuttle to Harrah’s${CONTINUED_SUFFIX}`],
    ]);
    for (const p of parts) expect(p.startDateTime.slice(0, 10)).toBe(p.endDateTime.slice(0, 10));
  });

  it('drops an empty pre-midnight part', () => {
    const parts = personalTimeEntries(at('2026-12-03', '23:56'), at('2026-12-04', '00:20'), { title: 'Cab to ARIA' }, tz);
    expect(parts.map((p) => p.startDateTime)).toEqual(['2026-12-04T00:00:00']);
  });

  it('keeps every field within the API limits and free of risky characters', () => {
    const long = 'Walk 6 min through the Venetian Expo, over the skybridge {east} | then follow signs ^ to the Forum `hall` \\ ';
    const [e] = personalTimeEntries(at('2026-12-01', '09:00'), at('2026-12-01', '09:20'), {
      title: `🎉 ${'Dinner with the Serverless team '.repeat(8)}`,
      lines: [long, long, long],
      location: 'Wynn [Lafite]',
    }, tz);
    expect(e!.title.length).toBeLessThanOrEqual(PERSONAL_TIME_LIMITS.title - CONTINUED_SUFFIX.length);
    expect(e!.description.length).toBeLessThanOrEqual(PERSONAL_TIME_LIMITS.description);
    expect(e!.description.startsWith(`${SYNC_MARKER} `)).toBe(true);
    // The whole of every field, our own marker included: the first marker had square brackets, and the API refused every entry.
    for (const v of [e!.title, e!.description, e!.location!]) {
      expect(v).not.toMatch(/[{}|^\\`[\]]|\p{Extended_Pictographic}/u);
    }
    expect(e!.location).toBe('Wynn (Lafite)');
  });

  it('writes out the characters the API cuts off or drops', () => {
    // Live behaviour: "&" ends the field there, "%" can blank it, "+" comes back as a space.
    const [e] = personalTimeEntries(at('2026-12-01', '18:00'), at('2026-12-01', '20:00'), {
      title: 'R&D mixer (AnyCompany + Example Corp)',
      lines: ['Other options: Q&A night; 50% off drinks.'],
      location: 'Bar & Grill, The Venetian',
    }, tz);
    expect(e!.title).toBe('R and D mixer (AnyCompany plus Example Corp)');
    expect(e!.description).toBe(`${SYNC_MARKER} Other options: Q and A night; 50 percent off drinks.`);
    expect(e!.location).toBe('Bar and Grill, The Venetian');
    for (const v of [e!.title, e!.description, e!.location!]) expect(v).not.toMatch(/[&%+]/);
  });

  it('never writes a block shorter than the API accepts', () => {
    const span = (date: string, from: string, toDate: string, to: string) =>
      personalTimeEntries(at(date, from), at(toDate, to), { title: 'Walk to Wynn' }, tz).map((p) => [p.startDateTime.slice(11, 16), p.endDateTime.slice(11, 16)]);
    // A 5-minute walk keeps its leave-by time and ends later.
    expect(span('2026-12-01', '13:35', '2026-12-01', '13:40')).toEqual([['13:35', '13:45']]);
    // No room before midnight: it starts earlier.
    expect(span('2026-12-03', '23:50', '2026-12-03', '23:55')).toEqual([['23:45', '23:55']]);
    // Both halves of a split block.
    expect(span('2026-12-03', '23:50', '2026-12-04', '00:05')).toEqual([['23:45', '23:55'], ['00:00', '00:10']]);
    // Long enough already: untouched.
    expect(span('2026-12-01', '13:35', '2026-12-01', '13:45')).toEqual([['13:35', '13:45']]);
  });

  it('keeps every synced plan entry long enough, on one date', () => {
    const entries = desiredPersonalTime(week().week, w, { ...opts, includeMeals: true });
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      const mins = (h: string) => Number(h.slice(11, 13)) * 60 + Number(h.slice(14, 16));
      expect(e.startDateTime.slice(0, 10)).toBe(e.endDateTime.slice(0, 10));
      expect(mins(e.endDateTime) - mins(e.startDateTime)).toBeGreaterThanOrEqual(PERSONAL_TIME_MIN_MINUTES);
    }
  });

  it('still owns entries written with the first marker', () => {
    expect(isSyncEntry({ description: `${SYNC_MARKER} Leave by 1:35 PM.` })).toBe(true);
    expect(isSyncEntry({ description: '[auto:Invent] Leave by 1:35 PM.' })).toBe(true);
    expect(isSyncEntry({ description: 'Dinner with friends' })).toBe(false);
    expect(isSyncEntry({ description: 'About auto:Invent' })).toBe(false);
    const { week: plan } = week();
    const schedule = {
      reserved: [],
      favorites: [],
      personalTime: [{ personalTimeId: 'old', title: 'Walk to Nowhere', description: '[auto:Invent] old', startDateTime: '2026-11-30T12:00:00', endDateTime: '2026-11-30T12:15:00' }],
    };
    expect(computeSync(plan, schedule, w, opts).personalTimeToDelete).toEqual(['old']);
  });

  it('keeps every synced plan entry within the description limit', () => {
    const entries = desiredPersonalTime(week().week, w, opts);
    for (const e of entries) expect(e.description.length).toBeLessThanOrEqual(PERSONAL_TIME_LIMITS.description);
  });
});
