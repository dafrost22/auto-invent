import { describe, expect, it } from 'vitest';
import { defaultPlanRequest } from '@auto-invent/core';
import { liveReserved } from '../src/lib/reserved';

const request = (reserved: string[]) => ({ ...defaultPlanRequest({ days: ['2026-12-01'], hotelId: 'mgm-grand' }), reserved });

describe('reservations follow the official schedule', () => {
  it('drops a seat released in the official app', () => {
    expect(liveReserved(request(['A', 'B', 'C']), { reserved: ['A', 'C'] })).toEqual(['A', 'C']);
  });

  it('picks up a seat reserved elsewhere, such as in the official app', () => {
    expect(liveReserved(request(['A']), { reserved: ['A', 'D'] })).toEqual(['A', 'D']);
  });

  it('changes nothing when they already match, in any order', () => {
    expect(liveReserved(request(['A', 'B']), { reserved: ['B', 'A'] })).toBeNull();
  });

  it('changes nothing without a schedule to compare against', () => {
    expect(liveReserved(request(['A']), null)).toBeNull();
    expect(liveReserved(null, { reserved: ['A'] })).toBeNull();
  });
});
