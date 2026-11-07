import { describe, expect, it } from 'vitest';
import {
  MIN,
  epochToLocal,
  formatTime,
  fromPersonalTimeString,
  roundTo5,
  toPersonalTimeString,
  windowToEpochs,
  zonedToEpoch,
} from '../src/time';

const TZ = 'America/Los_Angeles';

describe('time', () => {
  it('converts local Las Vegas wall time to UTC (PST in December)', () => {
    expect(zonedToEpoch('2026-12-01', '08:30', TZ)).toBe(Date.parse('2026-12-01T16:30:00Z'));
    expect(epochToLocal(Date.parse('2026-12-01T16:30:00Z'), TZ)).toEqual({ date: '2026-12-01', time: '08:30', weekday: 2 });
  });

  it('handles the DST boundary (PDT in early November)', () => {
    expect(zonedToEpoch('2026-10-15', '09:00', TZ)).toBe(Date.parse('2026-10-15T16:00:00Z'));
  });

  it('writes personal time as suffix-less Las Vegas wall-clock time, as the API requires', () => {
    const t = zonedToEpoch('2026-12-02', '13:35', TZ);
    const s = toPersonalTimeString(t, TZ);
    expect(s).toBe('2026-12-02T13:35:00');
    expect(s).not.toMatch(/Z|[+-]\d\d:\d\d$/);
    expect(fromPersonalTimeString(s, TZ)).toBe(t);
  });

  it('keeps the local date for late-evening blocks (UTC is already the next day)', () => {
    const t = zonedToEpoch('2026-12-03', '23:30', TZ);
    expect(toPersonalTimeString(t, TZ)).toBe('2026-12-03T23:30:00');
    expect(fromPersonalTimeString('2026-12-03T23:30:00', TZ)).toBe(Date.parse('2026-12-04T07:30:00Z'));
  });

  it('rounds to 5-minute increments', () => {
    const t = Date.parse('2026-12-02T21:33:20Z');
    expect(toPersonalTimeString(roundTo5(t, 'floor'), TZ)).toBe('2026-12-02T13:30:00');
    expect(toPersonalTimeString(roundTo5(t, 'ceil'), TZ)).toBe('2026-12-02T13:35:00');
    expect((roundTo5(t, 'ceil') - roundTo5(t, 'floor')) % (5 * MIN)).toBe(0);
  });

  it('resolves after-midnight windows onto the next day', () => {
    const [s, e] = windowToEpochs({ date: '2026-12-03', start: '19:00', end: '00:30', nextDay: true }, TZ);
    expect(e - s).toBe(5.5 * 60 * MIN);
  });

  it('formats 12-hour times compactly', () => {
    expect(formatTime(zonedToEpoch('2026-12-01', '13:35', TZ), TZ)).toBe('1:35pm');
    expect(formatTime(zonedToEpoch('2026-12-01', '09:00', TZ), TZ)).toBe('9am');
  });
});
