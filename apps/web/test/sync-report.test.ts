import { describe, expect, it } from 'vitest';
import type { SyncResult } from '../src/lib/backend';
import { addedReport, removedReport, syncReport } from '../src/lib/sync-report';

const result = (over: Partial<SyncResult> = {}): SyncResult => ({
  simulated: false,
  plan: { favoritesToAdd: ['A', 'B'], staleFavorites: [], personalTimeToCreate: [{}, {}, {}], personalTimeToDelete: [], unchanged: 0 },
  failures: [],
  ...over,
});

describe('what a write to the official schedule reports', () => {
  it('says what was added when everything landed', () => {
    expect(syncReport(result())).toEqual({ text: 'Added 2 favorites and 3 travel and commitment blocks.', tone: 'ok' });
    expect(syncReport(result({ simulated: true, unconfirmed: [] })).text).toMatch(/^Demo: added 2 favorites/);
  });

  it('counts only what the schedule accepted, and names what it refused', () => {
    const r = syncReport(
      result({
        failures: [
          { op: 'create-personal-time', id: 'Walk to Wynn', code: 'validation' },
          { op: 'create-personal-time', id: 'Dinner', code: 'validation' },
          { op: 'create-personal-time', id: 'Lunch', code: 'validation' },
          { op: 'favorite', id: 'A', code: 'other' },
        ],
      }),
    );
    expect(r.tone).toBe('warn');
    expect(r.text).toBe('Added 1 favorite and 0 travel and commitment blocks; the re:Invent schedule refused 3: “Walk to Wynn”, “Dinner” and 1 more; 1 other change failed.');
  });

  it('names a block that was accepted but can’t be seen yet', () => {
    const r = syncReport(result({ unconfirmed: ['Walk to Wynn'] }));
    expect(r).toEqual({ text: 'Added 2 favorites and 3 travel and commitment blocks; 1 not showing there yet: “Walk to Wynn”.', tone: 'warn' });
  });

  it('never claims a favorite was removed: ones that left the plan are reported as still there', () => {
    const plan = { favoritesToAdd: [], staleFavorites: ['A', 'B', 'C'], personalTimeToCreate: [{}], personalTimeToDelete: [], unchanged: 0 };
    expect(syncReport(result({ plan }))).toEqual({
      text: 'Added 1 travel and commitment block. 3 favorites auto:Invent added are no longer in your plan; nothing was removed.',
      tone: 'ok',
    });
    expect(syncReport(result({ plan: { ...plan, staleFavorites: ['A'], personalTimeToCreate: [] } })).text).toBe(
      'Nothing to add. 1 favorite auto:Invent added is no longer in your plan; nothing was removed.',
    );
  });

  it('says when it took off outdated blocks of its own', () => {
    const plan = { favoritesToAdd: [], staleFavorites: [], personalTimeToCreate: [{}, {}], personalTimeToDelete: ['old-1', 'old-2'], unchanged: 0 };
    expect(syncReport(result({ plan })).text).toBe('Added 2 travel and commitment blocks; took off 2 outdated blocks of its own.');
    expect(syncReport(result({ plan, failures: [{ op: 'delete-personal-time', id: 'old-1', code: 'service' }] })).text).toBe(
      'Added 2 travel and commitment blocks; took off 1 outdated block of its own; 1 other change failed.',
    );
  });

  it('reports the favorites the attendee chose to remove', () => {
    expect(removedReport({ simulated: false, removed: ['A', 'B'], failures: [] })).toEqual({ text: 'Removed 2 favorites from your re:Invent schedule.', tone: 'ok' });
    expect(removedReport({ simulated: true, removed: ['A'], failures: [] }).text).toBe('Demo: removed 1 favorite from your practice re:Invent schedule.');
    expect(removedReport({ simulated: false, removed: ['A'], failures: [{ id: 'B', code: 'service' }] })).toEqual({
      text: 'Removed 1 favorite from your re:Invent schedule; couldn’t remove 1 favorite.',
      tone: 'warn',
    });
    expect(removedReport({ simulated: false, removed: [], failures: [{ id: 'B', code: 'notOurs', message: 'auto:Invent didn’t add this favorite, so it won’t remove it.' }] })).toEqual({
      text: 'Couldn’t remove that favorite: auto:Invent didn’t add this favorite, so it won’t remove it.',
      tone: 'warn',
    });
  });

  it('only counts what the sync set out to write', () => {
    const none = { favoritesToAdd: [], staleFavorites: [], personalTimeToCreate: [], personalTimeToDelete: [], unchanged: 4 };
    // Favorites left alone: travel and events only.
    expect(syncReport(result({ plan: { ...none, personalTimeToCreate: [{}, {}] } })).text).toBe('Added 2 travel and commitment blocks.');
    // A favorites-only sync.
    expect(syncReport(result({ plan: { ...none, favoritesToAdd: ['A'] } })).text).toBe('Added 1 favorite.');
    expect(syncReport(result({ plan: none }))).toEqual({ text: 'Nothing to change: your re:Invent schedule already matches your plan.', tone: 'ok' });
    expect(syncReport(result({ plan: none, simulated: true })).text).toMatch(/^Demo: nothing to change/);
  });

  it('reports one event the same way', () => {
    expect(addedReport('Dinner', { simulated: false, via: 'mcp', confirmed: true })).toEqual({ text: 'Added “Dinner” to your re:Invent schedule (via the Events MCP server)', tone: 'ok' });
    expect(addedReport('Dinner', { simulated: false, via: 'rest' }).text).toMatch(/via the REST API/);
    expect(addedReport('Dinner', { simulated: false, via: 'mcp', confirmed: false })).toMatchObject({ tone: 'warn', text: expect.stringMatching(/isn’t showing there yet/) });
    expect(addedReport('Dinner', { simulated: true, via: 'demo' }).text).toMatch(/^Demo: added “Dinner”/);
  });
});
