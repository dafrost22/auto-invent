import { describe, expect, it } from 'vitest';
import { EventsClient } from '@auto-invent/core';
import { EventsMcp } from '../src/events-mcp';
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
