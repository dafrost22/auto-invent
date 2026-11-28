import { describe, expect, it } from 'vitest';
import { EventsApiError, EventsClient, type PersonalTimeInput } from '@auto-invent/core';
import { EventsMcp, mcpRefusal } from '../src/events-mcp';
import { ScheduleGateway } from '../src/schedule-gateway';
import { fakeEventsMcp } from './support/fake-events-mcp';

function restStub() {
  const hits: string[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    hits.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
    const body = url.endsWith('/favorites') ? { result: { successful: ['A'], failed: [] } } : { schedule: { reserved: [], favorites: ['REST'], personalTime: [] } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { hits, client: new EventsClient({ fetch, getAccessToken: async () => 'tok' }) };
}

describe('ScheduleGateway: MCP first, REST fallback', () => {
  it('reads the schedule and writes favorites and personal time through MCP', async () => {
    const mcp = fakeEventsMcp();
    const rest = restStub();
    const gw = new ScheduleGateway(new EventsMcp(async () => 'tok', mcp.transport), rest.client);
    const s = await gw.getSchedule();
    expect(s.via).toBe('mcp');
    expect(s.value.reserved).toEqual(['DMO-SVL301']);
    expect((await gw.associateFavorites(['X'])).value.successful).toEqual(['X']);
    await gw.createPersonalTime({ startDateTime: '2026-12-01T19:00:00', endDateTime: '2026-12-01T20:00:00', title: 'Dinner', description: 'x', location: 'Wynn' });
    expect(mcp.calls.map((c) => c.tool)).toEqual(['GetSchedule', 'AssociateFavorites', 'CreatePersonalTime']);
    expect(gw.counts).toEqual({ mcp: 3, rest: 0 });
    expect(rest.hits).toHaveLength(0);
  });

  it('falls back to REST when an MCP tool’s schema doesn’t match our arguments', async () => {
    const mcp = fakeEventsMcp({ favoritesArg: 'sessions' });
    const rest = restStub();
    const gw = new ScheduleGateway(new EventsMcp(async () => 'tok', mcp.transport), rest.client);
    const r = await gw.associateFavorites(['A']);
    expect(r.via).toBe('rest');
    expect(rest.hits).toEqual(['POST /v1/events/reinvent2026/favorites']);
    expect(gw.status().recent[0]!.note).toMatch(/don't match its schema/);
  });

  it('falls back to REST when not signed in to MCP', async () => {
    const rest = restStub();
    const gw = new ScheduleGateway(new EventsMcp(async () => undefined), rest.client);
    expect((await gw.getSchedule()).via).toBe('rest');
  });
});

describe('ScheduleGateway: a write the API refuses', () => {
  const dinner: PersonalTimeInput = { startDateTime: '2026-12-01T19:00:00', endDateTime: '2026-12-01T20:00:00', title: 'Dinner', description: '(auto:Invent) x', location: 'Wynn' };
  const gateway = (opts: Parameters<typeof fakeEventsMcp>[0] = {}) => {
    const mcp = fakeEventsMcp(opts);
    const rest = restStub();
    const waits: number[] = [];
    const gw = new ScheduleGateway(new EventsMcp(async () => 'tok', mcp.transport), rest.client, undefined, undefined, async (ms) => void waits.push(ms));
    return { mcp, rest, gw, waits };
  };

  it('reads a refusal out of an ordinary MCP result', () => {
    expect(mcpRefusal({ message: 'The personal time entry could not be applied', httpStatus: 400 })).toEqual({ status: 400, message: 'The personal time entry could not be applied' });
    expect(mcpRefusal({ httpStatus: 409 })).toMatchObject({ status: 409 });
    for (const fine of [{ content: '' }, { schedule: { reserved: [] } }, { httpStatus: 204 }, 'text', undefined, null]) expect(mcpRefusal(fine)).toBeNull();
  });

  it('fails instead of reporting success, and doesn’t send it again over REST', async () => {
    // The live server answers a refused write with isError unset, so it used to count as written.
    const { mcp, rest, gw } = gateway({ refusePersonalTime: () => 400 });
    const err = await gw.createPersonalTime(dinner).catch((e) => e);
    expect(err).toBeInstanceOf(EventsApiError);
    expect(err).toMatchObject({ kind: 'validation', status: 400, message: 'The personal time entry could not be applied' });
    expect(mcp.schedule.personalTime).toHaveLength(0);
    expect(rest.hits).toHaveLength(0);
    expect(gw.status().recent[0]).toMatchObject({ op: 'CreatePersonalTime', via: 'mcp' });
    expect(gw.status().recent[0]!.note).toMatch(/refused \(400\)/);
  });

  it('hands a throttled or signed-out write to REST, which knows how to wait or refresh', async () => {
    for (const status of [401, 429]) {
      const { rest, gw } = gateway({ refusePersonalTime: () => status });
      expect((await gw.createPersonalTime(dinner)).via).toBe('rest');
      expect(rest.hits).toEqual(['POST /v1/events/reinvent2026/personal-time']);
    }
  });

  it('treats removing something already gone as done', async () => {
    const { gw } = gateway();
    await expect(gw.deletePersonalTime('never-there')).resolves.toMatchObject({ via: 'mcp' });
  });

  it('confirms what it wrote by reading the schedule back, waiting for an entry that is slow to show', async () => {
    const { mcp, gw, waits } = gateway({ lagReads: 1 });
    await gw.createPersonalTime(dinner);
    expect(await gw.missingPersonalTime([dinner])).toEqual([]);
    expect(mcp.calls.filter((c) => c.tool === 'GetSchedule')).toHaveLength(2);
    expect(waits).toEqual([1500]);
  });

  it('names an entry that never shows up, after a few reads', async () => {
    const { mcp, gw } = gateway();
    await gw.createPersonalTime(dinner);
    const walk = { ...dinner, title: 'Walk to Wynn' };
    expect(await gw.missingPersonalTime([dinner, walk])).toEqual([walk]);
    expect(mcp.calls.filter((c) => c.tool === 'GetSchedule')).toHaveLength(3);
    // Two blocks that read the same need two entries on the schedule.
    expect(await gw.missingPersonalTime([dinner, dinner], 1)).toEqual([dinner]);
  });
});
