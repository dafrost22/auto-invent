import { describe, expect, it } from 'vitest';
import { zonedToEpoch } from '../src/time';
import { defaultTravelPrefs, monorailRunning, planLeg } from '../src/travel';
import { resolveVenue } from '../src/world';
import { realWorld, testWorld } from './helpers';

const TZ = 'America/Los_Angeles';
const w = testWorld();
const prefs = defaultTravelPrefs();
const at = (date: string, time: string) => zonedToEpoch(date, time, TZ);

describe('mode selection', () => {
  it('walks indoors between the Venetian and Caesars Forum', () => {
    const leg = planLeg(w, 'venetian', 'caesars-forum', at('2026-11-30', '10:00'), prefs);
    expect(leg.mode).toBe('walk');
    expect(leg.indoor).toBe(true);
    expect(leg.minutes).toBe(12);
  });

  it('uses the shuttle between non-walkable venues during session hours', () => {
    const leg = planLeg(w, 'mgm-grand', 'venetian', at('2026-11-30', '10:00'), prefs);
    expect(leg.mode).toBe('shuttle');
  });

  it('never uses the shuttle from a rooms-only hotel; the monorail is free with a badge', () => {
    const leg = planLeg(w, 'harrahs', 'mgm-grand', at('2026-11-30', '10:00'), prefs);
    expect(leg.mode).toBe('monorail');
    expect(leg.steps.join(' ')).toMatch(/free with your badge/);
  });

  it('suggests a cab late Monday only because the monorail has closed, and says why', () => {
    const t = at('2026-12-01', '00:30'); // just after midnight Monday night
    expect(monorailRunning(w, t)).toBe(false);
    const leg = planLeg(w, 'mgm-grand', 'encore', t, prefs);
    expect(leg.mode).toBe('cab');
    expect(leg.reason).toMatch(/Monorail closed/);
  });

  it('keeps the monorail running until 2am on Tuesday night', () => {
    expect(monorailRunning(w, at('2026-12-02', '01:30'))).toBe(true);
    expect(monorailRunning(w, at('2026-12-02', '02:30'))).toBe(false);
  });

  it('treats the airport as a cab transfer', () => {
    const leg = planLeg(w, 'las-t1', 'harrahs', at('2026-11-29', '15:00'), prefs);
    expect(leg.mode).toBe('cab');
    expect(leg.reason).toMatch(/Airport/);
  });

  it('only suggests a cab when nothing else arrives in time', () => {
    const t = at('2026-11-30', '10:00');
    const relaxed = planLeg(w, 'mgm-grand', 'venetian', t, prefs, t + 60 * 60_000);
    expect(relaxed.mode).not.toBe('cab');
    const tight = planLeg(w, 'mgm-grand', 'venetian', t, prefs, t + 20 * 60_000);
    expect(['cab', 'shuttle', 'monorail']).toContain(tight.mode);
    if (tight.mode === 'cab') expect(tight.reason).toMatch(/Only a cab arrives in time/);
  });

  it('prefers accessible transportation for wheelchair users over long walks', () => {
    const leg = planLeg(w, 'venetian', 'caesars-palace', at('2026-11-30', '10:00'), { ...prefs, mobility: 'wheelchair' });
    expect(leg.mode).not.toBe('walk');
  });

  it('maps catalog venue strings to campus properties', () => {
    expect(resolveVenue(w, 'The Venetian')).toBe('venetian');
    expect(resolveVenue(w, 'Venetian, Level 2')).toBe('venetian');
    expect(resolveVenue(w, 'MGM Grand')).toBe('mgm-grand');
    expect(resolveVenue(w, 'Mandalay Bay')).toBeNull();
  });
});

describe('real-catalog quirks', () => {
  it('reads the venue from the room when the venue field is empty', async () => {
    const { venueFromRoom } = await import('../src/catalog');
    expect(venueFromRoom('Caesars Palace | Level 1 | Room 101 | Theater A')).toBe('Caesars Palace');
    expect(venueFromRoom('Wynn/Encore | Convention Level | Salon 2')).toBe('Wynn/Encore');
    expect(venueFromRoom('Level 2 | Hall X | Expo | Theater 1')).toBeUndefined();
    expect(resolveVenue(w, 'Caesars Palace')).toBe('caesars-palace');
  });

  it('defaults placeholder lengths by format', async () => {
    const { sessionLength } = await import('../src/catalog');
    expect(sessionLength('0', 'Lightning talk')).toBe(20);
    expect(sessionLength(undefined, 'Chalk talk')).toBe(60);
    expect(sessionLength('90', 'Lab')).toBe(90);
  });

  it('takes your usual mode when it is on time and not much slower, but never over a short walk', () => {
    const w = realWorld();
    const at = zonedToEpoch('2026-12-03', '17:00', 'America/Los_Angeles');
    const usual = { ...defaultTravelPrefs(), preferModes: ['monorail' as const] };
    expect(planLeg(w, 'mgm-grand', 'venetian', at, defaultTravelPrefs()).mode).toBe('shuttle');
    const habit = planLeg(w, 'mgm-grand', 'venetian', at, usual);
    expect(habit.mode).toBe('monorail');
    expect(habit.reason).toMatch(/^Your usual/);
    // Much slower than the shuttle (MGM Grand to Wynn): the shuttle still wins.
    expect(planLeg(w, 'mgm-grand', 'wynn', at, usual).mode).toBe('shuttle');
    // A one-stop hop with long walks either end isn't worth it (Caesars Forum to Caesars Palace).
    expect(planLeg(w, 'caesars-forum', 'caesars-palace', at, usual).mode).toBe('shuttle');
    // A comfortable walk still beats it.
    expect(planLeg(w, 'venetian', 'wynn', at, usual).mode).toBe('walk');
  });

  it('takes your usual ride over a walk longer than you like', () => {
    const w = realWorld();
    const evening = zonedToEpoch('2026-11-30', '19:00', 'America/Los_Angeles');
    const usual = { ...defaultTravelPrefs(), preferModes: ['monorail' as const] };
    const plain = planLeg(w, 'venetian', 'mgm-grand', evening, defaultTravelPrefs());
    expect(plain.minutes).toBeGreaterThan(defaultTravelPrefs().maxWalkMin);
    expect(planLeg(w, 'venetian', 'mgm-grand', evening, usual).mode).toBe('monorail');
  });
});
