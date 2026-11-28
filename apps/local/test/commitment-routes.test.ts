import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventsClient, zonedToEpoch, type WeekPlan } from '@auto-invent/core';
import { loadWorld } from '../src/data';
import { EventsMcp } from '../src/events-mcp';
import { ScheduleGateway } from '../src/schedule-gateway';
import { createApp, type AppDeps } from '../src/server';
import { Store } from '../src/store';
import { fakeEventsMcp, type FakeEventsOptions } from './support/fake-events-mcp';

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
    const party = { title: 'After-hours party', start: zonedToEpoch('2026-11-30', '19:30', world.tz), end: zonedToEpoch('2026-11-30', '22:30', world.tz), placeId: 'venetian' };
    await post('/api/schedule/commitment', party);
    expect(await read()).toEqual(['The Venetian']);
    // The venue is filled in afterwards: the old entry comes off and the new one says where.
    expect(await (await post('/api/schedule/commitment/remove', party)).json()).toMatchObject({ removed: 1 });
    await post('/api/schedule/commitment', { ...party, room: 'Rooftop Bar' });
    expect(await read()).toEqual(['Rooftop Bar, The Venetian']);
  });

  it('writes an option marked as one, and keeps it apart from the pick with the same name', async () => {
    const world = await loadWorld();
    const a = createApp({ mode: 'demo', port: 8485, store: new Store(dir), world } as unknown as AppDeps);
    const post = (path: string, body: unknown) =>
      a.request(`http://localhost:8485${path}`, { method: 'POST', headers: { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const read = async () => (await new Store(dir).read<{ demoSchedule: { personalTime: Array<{ title: string; location?: string; description: string }> } }>('demo-state.json'))!.demoSchedule.personalTime;
    const party = { title: 'Partner party', start: zonedToEpoch('2026-12-01', '19:00', world.tz), end: zonedToEpoch('2026-12-01', '21:00', world.tz), placeId: 'wynn', room: 'Rooftop Bar' };
    await post('/api/schedule/commitment', party);
    await post('/api/schedule/commitment', { ...party, option: true });
    expect((await read()).map((p) => [p.title, p.location])).toEqual([
      ['Partner party', 'Rooftop Bar, Wynn'],
      ['Option: Partner party', 'Rooftop Bar, Wynn'],
    ]);
    expect((await read())[1]!.description).toBe('(auto:Invent) One of your options for this time. Switch in auto:Invent.');
    // Switching to it: the option entry comes off, and the pick's entry of the same name stays.
    expect(await (await post('/api/schedule/commitment/remove', { ...party, option: true })).json()).toMatchObject({ removed: 1 });
    expect((await read()).map((p) => p.title)).toEqual(['Partner party']);
    expect(await (await post('/api/schedule/commitment/remove', { ...party, option: true })).json()).toMatchObject({ removed: 0 });
  });

  // Signed in: the same routes against a stand-in for the official schedule that behaves like the live one.
  const signedIn = async (opts: FakeEventsOptions = {}) => {
    const world = await loadWorld();
    const mcp = fakeEventsMcp(opts);
    const rest = new EventsClient({ fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch, getAccessToken: async () => 'tok' });
    const gateway = new ScheduleGateway(new EventsMcp(async () => 'tok', mcp.transport), rest, undefined, undefined, async () => undefined);
    const a = createApp({ mode: 'real', port: 8485, store: new Store(dir), world, gateway, hub: { emit() {} } } as unknown as AppDeps);
    const post = (path: string, body: unknown) =>
      a.request(`http://localhost:8485${path}`, { method: 'POST', headers: { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const at = (hhmm: string) => zonedToEpoch('2026-12-01', hhmm, world.tz);
    return { mcp, post, at };
  };

  it('says so when the official schedule refuses an event, instead of reporting it added', async () => {
    const { mcp, post, at } = await signedIn({ refusePersonalTime: () => 400 });
    const res = await post('/api/schedule/commitment', { title: 'Partner party', start: at('19:00'), end: at('21:00'), placeId: 'wynn' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'validation', message: 'The personal time entry could not be applied' });
    expect(mcp.schedule.personalTime).toHaveLength(0);
  });

  it('writes an event the official schedule will take as sent, and confirms it is there', async () => {
    // What the live API does: square brackets are refused, and "&" silently ends the field.
    const { mcp, post, at } = await signedIn({ refusePersonalTime: (a) => (/[[\]]/.test(`${a.title}${a.description}${a.location}`) ? 400 : null) });
    const res = await post('/api/schedule/commitment', { title: 'Food & drinks [members]', start: at('19:00'), end: at('21:00'), placeId: 'wynn', room: 'Bar + Grill' });
    expect(await res.json()).toEqual({ simulated: false, via: 'mcp', confirmed: true });
    expect(mcp.schedule.personalTime).toHaveLength(1);
    const entry = mcp.schedule.personalTime[0]!;
    expect(entry).toMatchObject({ title: 'Food and drinks (members)', location: 'Bar plus Grill, Wynn', startDateTime: '2026-12-01T19:00:00', endDateTime: '2026-12-01T21:00:00' });
    expect(`${entry.title}${entry.description}${entry.location}`).not.toMatch(/[[\]&%+]/);
  });

  it('reports an event as sent but not yet showing when the schedule is slow to list it', async () => {
    const { post, at } = await signedIn({ lagReads: 99 });
    const res = await post('/api/schedule/commitment', { title: 'Partner party', start: at('19:00'), end: at('21:00'), placeId: 'wynn' });
    expect(await res.json()).toEqual({ simulated: false, via: 'mcp', confirmed: false });
  });

  it('a full write-back names what was refused and counts nothing it didn’t write', async () => {
    const { mcp, post, at } = await signedIn({ refusePersonalTime: (a) => (a.title === 'Team dinner' ? 400 : null) });
    const commitments = [
      { id: 'c1', title: 'Customer meeting', start: at('13:00'), end: at('13:30'), placeId: 'wynn', kind: 'meeting' },
      { id: 'c2', title: 'Team dinner', start: at('19:00'), end: at('21:00'), placeId: 'wynn', kind: 'event' },
    ];
    const week = {
      days: [{ date: '2026-12-01', items: commitments.map((c) => ({ kind: 'commitment', commitmentId: c.id, commitmentKind: c.kind, title: c.title, start: c.start, end: c.end, placeId: c.placeId })) }],
      request: { anchors: [], commitments },
    } as unknown as WeekPlan;
    const res = await post('/api/sync', { week, options: { includeTravel: true, includeCommitments: true, includeMeals: false } });
    const body = (await res.json()) as { failures: Array<Record<string, string>>; unconfirmed: string[] };
    expect(body.failures).toEqual([{ op: 'create-personal-time', id: 'Team dinner', code: 'validation', message: 'The personal time entry could not be applied' }]);
    expect(body.unconfirmed).toEqual([]);
    expect(mcp.schedule.personalTime.map((p) => p.title)).toEqual(['Customer meeting']);
  });

  it('a full write-back puts the options an attendee holds beside their pick, and a second write adds nothing', async () => {
    const { mcp, post, at } = await signedIn();
    const commitments = [
      { id: 'c1', title: 'Partner reception', start: at('18:00'), end: at('20:00'), placeId: 'wynn', kind: 'event', group: 'c1' },
      { id: 'c2', title: 'Rooftop party', start: at('19:30'), end: at('22:30'), placeId: 'caesars-palace', kind: 'party', room: 'Bar & Grill', group: 'c1', standby: true },
    ];
    const week = {
      days: [{ date: '2026-12-01', items: [{ kind: 'commitment', commitmentId: 'c1', commitmentKind: 'event', title: 'Partner reception', start: at('18:00'), end: at('20:00'), placeId: 'wynn' }] }],
      request: { anchors: [], commitments },
    } as unknown as WeekPlan;
    const options = { includeTravel: true, includeCommitments: true, includeMeals: false };
    const first = (await (await post('/api/sync', { week, options })).json()) as { failures: unknown[]; unconfirmed: string[] };
    expect([first.failures, first.unconfirmed]).toEqual([[], []]);
    expect(mcp.schedule.personalTime.map((p) => [p.title, p.location])).toEqual([
      ['Partner reception', 'Wynn'],
      ['Option: Rooftop party', 'Bar and Grill, Caesars Palace'],
    ]);
    const again = (await (await post('/api/sync', { week, options })).json()) as { plan: { personalTimeToCreate: unknown[]; personalTimeToDelete: unknown[]; unchanged: number } };
    expect(again.plan).toMatchObject({ personalTimeToCreate: [], personalTimeToDelete: [], unchanged: 2 });
  });
});
