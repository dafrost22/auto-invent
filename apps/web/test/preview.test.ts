import { describe, expect, it } from 'vitest';
import { zonedToEpoch } from '@auto-invent/core';
import { previewExpired } from '../src/lib/preview';

const tz = 'America/Los_Angeles';
const at = (date: string, time: string) => zonedToEpoch(date, time, tz);

describe('the Now preview', () => {
  it('ends when the event starts, for a preview chosen before it', () => {
    expect(previewExpired(at('2026-11-25', '13:00'), at('2026-11-28', '23:59'), '2026-11-29', tz)).toBe(false);
    expect(previewExpired(at('2026-11-25', '13:00'), at('2026-11-29', '00:01'), '2026-11-29', tz)).toBe(true);
  });

  it('stays when it was chosen during the event, or there is none', () => {
    expect(previewExpired(at('2026-11-30', '09:00'), at('2026-12-01', '09:00'), '2026-11-29', tz)).toBe(false);
    expect(previewExpired(null, at('2026-12-01', '09:00'), '2026-11-29', tz)).toBe(false);
  });
});
