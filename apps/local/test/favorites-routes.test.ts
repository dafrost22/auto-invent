import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventsClient, type WeekPlan } from '@auto-invent/core';
import { loadWorld } from '../src/data';
import { EventsMcp } from '../src/events-mcp';
import { ScheduleGateway } from '../src/schedule-gateway';
import { createApp, type AppDeps } from '../src/server';
import { Store } from '../src/store';
import { fakeEventsMcp } from './support/fake-events-mcp';

// Writing a plan to the official schedule only adds. A favorite auto:Invent added, whose session
// has left the plan, is handed back for review; removing one takes the attendee's confirmation.
describe('favorites: a write only adds, and a removal is confirmed per session', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auto-invent-favs-'));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  // A plan with nothing in it: every favorite auto:Invent added earlier has left the plan.
  const emptyWeek = { days: [], request: { anchors: [], commitments: [] } } as unknown as WeekPlan;
  const options = { includeTravel: true, includeCommitments: true, includeMeals: false };
  const headers = { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' };

  const signedIn = async (managedFavorites: string[]) => {
    const world = await loadWorld();
    const mcp = fakeEventsMcp(); // favorites: ['DMO-AIM250']
    const rest = new EventsClient({ fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch, getAccessToken: async () => 'tok' });
    const gateway = new ScheduleGateway(new EventsMcp(async () => 'tok', mcp.transport), rest, undefined, undefined, async () => undefined);
    await new Store(dir).write('state.json', { managedFavorites });
    const a = createApp({ mode: 'real', port: 8485, store: new Store(dir), world, gateway, hub: { emit() {} } } as unknown as AppDeps);
    const post = (path: string, body: unknown) => a.request(`http://localhost:8485${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const managed = async () => (await new Store(dir).read<{ managedFavorites: string[] }>('state.json'))!.managedFavorites;
    return { mcp, post, managed };
  };

  it('a write never removes a favorite, even one that has left the plan', async () => {
    const { mcp, post, managed } = await signedIn(['DMO-AIM250']);
    const res = await post('/api/sync', { week: emptyWeek, options });
    const body = (await res.json()) as { plan: { staleFavorites: string[] }; failures: unknown[] };
    expect(body.plan.staleFavorites).toEqual(['DMO-AIM250']);
    expect(body.failures).toEqual([]);
    expect(mcp.calls.filter((c) => c.tool === 'DisassociateFavorite')).toHaveLength(0);
    expect(mcp.schedule.favorites).toEqual(['DMO-AIM250']);
    // Still known as one auto:Invent added, so it can be offered again.
    expect(await managed()).toEqual(['DMO-AIM250']);
  });

  it('refuses to remove a favorite without the attendee’s confirmation', async () => {
    const { mcp, post } = await signedIn(['DMO-AIM250']);
    for (const body of [{ sessionIds: ['DMO-AIM250'] }, { sessionIds: ['DMO-AIM250'], confirmed: 'yes' }, { confirmed: true }, { sessionIds: [], confirmed: true }]) {
      const res = await post('/api/favorites/remove', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'confirmationRequired' });
    }
    expect(mcp.calls.filter((c) => c.tool === 'DisassociateFavorite')).toHaveLength(0);
    expect(mcp.schedule.favorites).toEqual(['DMO-AIM250']);
  });

  it('removes only the sessions the attendee chose, and only favorites auto:Invent added', async () => {
    const { mcp, post, managed } = await signedIn(['DMO-AIM250', 'DMO-KEEP']);
    mcp.schedule.favorites.push('DMO-KEEP', 'DMO-MINE');
    const res = await post('/api/favorites/remove', { sessionIds: ['DMO-AIM250', 'DMO-MINE'], confirmed: true });
    expect(await res.json()).toEqual({
      simulated: false,
      removed: ['DMO-AIM250'],
      failures: [{ id: 'DMO-MINE', code: 'notOurs', message: 'auto:Invent didn’t add this favorite, so it won’t remove it.' }],
    });
    // The one that wasn't chosen and the attendee's own are both still favorites.
    expect(mcp.schedule.favorites).toEqual(['DMO-KEEP', 'DMO-MINE']);
    expect(mcp.calls.filter((c) => c.tool === 'DisassociateFavorite').map((c) => c.args.sessionId)).toEqual(['DMO-AIM250']);
    expect(await managed()).toEqual(['DMO-KEEP']);
  });

  it('works the same way in demo mode', async () => {
    const world = await loadWorld();
    await new Store(dir).write('demo-state.json', { managedFavorites: ['A'], demoSchedule: { reserved: [], favorites: ['A', 'MINE'], personalTime: [] } });
    const a = createApp({ mode: 'demo', port: 8485, store: new Store(dir), world } as unknown as AppDeps);
    const post = (path: string, body: unknown) => a.request(`http://localhost:8485${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const favorites = async () => (await new Store(dir).read<{ demoSchedule: { favorites: string[] } }>('demo-state.json'))!.demoSchedule.favorites;
    const synced = (await (await post('/api/sync', { week: emptyWeek, options })).json()) as { plan: { staleFavorites: string[] } };
    expect(synced.plan.staleFavorites).toEqual(['A']);
    expect(await favorites()).toEqual(['A', 'MINE']);
    expect((await post('/api/favorites/remove', { sessionIds: ['A'] })).status).toBe(400);
    expect(await (await post('/api/favorites/remove', { sessionIds: ['A'], confirmed: true })).json()).toEqual({ simulated: true, removed: ['A'], failures: [] });
    expect(await favorites()).toEqual(['MINE']);
  });
});
