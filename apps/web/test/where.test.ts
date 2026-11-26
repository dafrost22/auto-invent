import { describe, expect, it } from 'vitest';
import { needsVenue } from '../src/components/Where';

describe('asking where an event is', () => {
  it('asks for a venue at a campus property, for the kinds of thing that have one', () => {
    expect(needsVenue('property', 'party')).toBe(true);
    expect(needsVenue('property', 'meeting')).toBe(true);
    expect(needsVenue('property', 'event')).toBe(true);
  });

  it('doesn’t nag about a stadium, a personal block or a flight', () => {
    expect(needsVenue('place', 'party')).toBe(false);
    expect(needsVenue('property', 'other')).toBe(false);
    expect(needsVenue('property', 'flight')).toBe(false);
    expect(needsVenue(undefined, 'event')).toBe(false);
  });
});
