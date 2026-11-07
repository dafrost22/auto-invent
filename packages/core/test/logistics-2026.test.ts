import { describe, expect, it } from 'vitest';
import { venueFromRoom } from '../src/catalog';
import { defaultTravelPrefs, planLeg } from '../src/travel';
import { zonedToEpoch } from '../src/time';
import { replayCommitment, resolveVenue } from '../src/world';
import { realWorld } from './helpers';

// The official 2026 agenda (aws.amazon.com/events/reinvent/agenda, checked 2026-11-06).
const w = realWorld();
const at = (date: string, hhmm: string) => zonedToEpoch(date, hhmm, w.tz);
const modes = (from: string, to: string, date: string, hhmm: string) => {
  const leg = planLeg(w, from, to, at(date, hhmm), defaultTravelPrefs());
  return [leg.mode, ...leg.alternatives.map((a) => a.mode)];
};

describe('2026 logistics', () => {
  it('puts re:Play at Allegiant Stadium, 6:30 to 10:30 PM on Thursday', () => {
    const c = replayCommitment(w)!;
    expect(w.places.get(c.placeId)?.name).toBe('Allegiant Stadium');
    expect([c.start, c.end]).toEqual([at('2026-12-03', '18:30'), at('2026-12-03', '22:30')]);
  });

  it('reads catalog labels for Allegiant Stadium and rooms "located in" a venue', () => {
    expect(resolveVenue(w, venueFromRoom('Allegiant Stadium'))).toBe('replay-grounds');
    expect(resolveVenue(w, venueFromRoom('Tableau (located in Wynn)'))).toBe('wynn');
    expect(resolveVenue(w, venueFromRoom('TAP Sports Bar (located in MGM Grand)'))).toBe('mgm-grand');
    expect(resolveVenue(w, 'Wynn/Encore')).toBe('wynn');
    expect(venueFromRoom('Various Locations')).toBeUndefined();
  });

  it('runs a limited shuttle on Sunday and Friday', () => {
    expect(modes('mgm-grand', 'venetian', '2026-11-29', '12:00')).toContain('shuttle');
    expect(modes('mgm-grand', 'wynn', '2026-11-29', '12:00')).not.toContain('shuttle');
    expect(modes('venetian', 'mgm-grand', '2026-12-04', '09:00')).not.toContain('shuttle');
    expect(modes('mgm-grand', 'venetian', '2026-12-03', '09:00')).toContain('shuttle');
  });

  it('keeps to the published hours, including the re:Play service', () => {
    expect(modes('mgm-grand', 'venetian', '2026-12-03', '17:50')).not.toContain('shuttle');
    expect(modes('venetian', 'replay-grounds', '2026-12-03', '18:20')).toContain('shuttle');
    expect(modes('replay-grounds', 'venetian', '2026-12-03', '23:05')).not.toContain('shuttle');
  });

  it('never plans the Deuce', () => {
    for (const [d, t] of [['2026-12-01', '03:00'], ['2026-12-02', '13:00']] as const) {
      expect(modes('mgm-grand', 'wynn', d, t)).not.toContain('bus' as never);
    }
  });
});
