import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zonedToEpoch } from '@auto-invent/core';
import { loadWorld } from '../src/data';
import { createApp, type AppDeps } from '../src/server';
import { Store } from '../src/store';

// Switching to another evening option takes the old one off the official schedule, but only
// an entry auto:Invent wrote itself.
describe('commitment routes', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auto-invent-commit-'));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('removes the entry it wrote for a commitment, and leaves the attendee’s own alone', async () => {
    const world = await loadWorld();
    const a = createApp({ mode: 'demo', port: 8485, store: new Store(dir), world } as unknown as AppDeps);
    const post = (path: string, body: unknown) =>
      a.request(`http://localhost:8485${path}`, { method: 'POST', headers: { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const party = { title: 'Partner party', start: zonedToEpoch('2026-12-01', '19:00', world.tz), end: zonedToEpoch('2026-12-01', '21:00', world.tz), placeId: 'wynn' };
    await new Store(dir).write('demo-state.json', {
      demoSchedule: { reserved: [], favorites: [], personalTime: [{ personalTimeId: 'mine', title: 'Partner party', description: 'my own note', startDateTime: '2026-12-01T19:00:00', endDateTime: '2026-12-01T21:00:00' }] },
    });
    expect((await post('/api/schedule/commitment', party)).status).toBe(200);
    const removed = await post('/api/schedule/commitment/remove', party);
    expect(await removed.json()).toMatchObject({ removed: 1 });
    const left = (await new Store(dir).read<{ demoSchedule: { personalTime: Array<{ personalTimeId: string }> } }>('demo-state.json'))!.demoSchedule.personalTime;
    expect(left.map((p) => p.personalTimeId)).toEqual(['mine']);
  });

  it('writes the venue into the location, and still finds the entry to replace it', async () => {
    const world = await loadWorld();
    const a = createApp({ mode: 'demo', port: 8485, store: new Store(dir), world } as unknown as AppDeps);
    const post = (path: string, body: unknown) =>
      a.request(`http://localhost:8485${path}`, { method: 'POST', headers: { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const read = async () => (await new Store(dir).read<{ demoSchedule: { personalTime: Array<{ location?: string }> } }>('demo-state.json'))!.demoSchedule.personalTime.map((p) => p.location);
    const party = { title: 'After-hours party', start: zonedToEpoch('2026-11-30', '20:00', world.tz), end: zonedToEpoch('2026-11-30', '23:00', world.tz), placeId: 'venetian' };
    await post('/api/schedule/commitment', party);
    expect(await read()).toEqual(['The Venetian']);
    // The venue is filled in afterwards: the old entry comes off and the new one says where.
    expect(await (await post('/api/schedule/commitment/remove', party)).json()).toMatchObject({ removed: 1 });
    await post('/api/schedule/commitment', { ...party, room: 'Rooftop Bar' });
    expect(await read()).toEqual(['Rooftop Bar, The Venetian']);
  });
});
