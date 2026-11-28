import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

/**
 * An in-memory stand-in for the official Events MCP server (same tool names and REST-shaped
 * arguments), recording every call so tests can assert what the agent and app actually did.
 */
export const NS = 'AWSEventsPublicApi-Mcp-prod___';

export type FakeEventsOptions = {
  favoritesArg?: string;
  /** The API status to refuse a personal-time write with, if any. */
  refusePersonalTime?: (args: Record<string, unknown>) => number | null;
  /** How many schedule reads pass before a new personal-time entry shows up (the live service can lag). */
  lagReads?: number;
};

export function fakeEventsMcp(opts: FakeEventsOptions = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const schedule = { reserved: ['DMO-SVL301'], favorites: ['DMO-AIM250'], personalTime: [] as Array<Record<string, unknown>> };
  const json = (x: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(x) }] });
  // What the live server sends: a write that worked answers `{"content":""}`, and a refused one
  // answers with the API's error body and status as an ordinary result (`isError` is not set).
  const done = () => json({ content: '' });
  const refused = (httpStatus: number) => json({ message: httpStatus === 400 ? 'The personal time entry could not be applied' : `Refused with ${httpStatus}`, httpStatus });
  const unseen = new Map<string, number>();

  const make = () => {
    const real = new McpServer({ name: 'fake-awsevents', version: '1.0.0' });
    // Namespace tool names exactly like the live server ("AWSEventsPublicApi-Mcp-prod___GetSchedule").
    const server = { registerTool: ((name: string, ...rest: unknown[]) => (real.registerTool as (...a: unknown[]) => unknown)(`${NS}${name}`, ...rest)) as McpServer['registerTool'] };
    server.registerTool('ListEvents', { description: 'Lists events', inputSchema: {} }, async () => json({ items: [] }));
    server.registerTool('GetEvent', { description: 'Gets an event', inputSchema: { eventId: z.string() } }, async (a) => json({ event: { eventId: a.eventId } }));
    server.registerTool('GetSchedule', { description: "Gets the caller's schedule", inputSchema: { eventId: z.string() } }, async (a) => {
      calls.push({ tool: 'GetSchedule', args: a });
      const personalTime = schedule.personalTime.filter((p) => !unseen.get(String(p.personalTimeId)));
      for (const [id, reads] of unseen) unseen.set(id, reads - 1);
      return json({ schedule: { ...schedule, personalTime } });
    });
    server.registerTool('GetSession', { description: 'Gets a session', inputSchema: { eventId: z.string(), sessionId: z.string() } }, async (a) => {
      calls.push({ tool: 'GetSession', args: a });
      return json({ session: { sessionId: a.sessionId, title: 'Fake', seatAvailability: 'limited' } });
    });
    server.registerTool('ListSessions', { description: 'Lists sessions', inputSchema: { eventId: z.string() } }, async () => json({ items: [], totalCount: 0 }));
    const favArg = opts.favoritesArg ?? 'sessionIds';
    server.registerTool('AssociateFavorites', { description: 'Favorites sessions', inputSchema: { eventId: z.string(), [favArg]: z.array(z.string()) } }, async (a) => {
      calls.push({ tool: 'AssociateFavorites', args: a });
      const ids = (a as Record<string, string[]>)[favArg] ?? [];
      schedule.favorites.push(...ids);
      return json({ result: { successful: ids, failed: [] } });
    });
    server.registerTool('DisassociateFavorite', { description: 'Unfavorites', inputSchema: { eventId: z.string(), sessionId: z.string() } }, async (a) => {
      calls.push({ tool: 'DisassociateFavorite', args: a });
      const k = schedule.favorites.indexOf(a.sessionId);
      if (k < 0) return refused(404);
      schedule.favorites.splice(k, 1);
      return done();
    });
    server.registerTool(
      'CreatePersonalTime',
      {
        description: 'Adds personal time',
        inputSchema: { eventId: z.string(), startDateTime: z.string(), endDateTime: z.string(), title: z.string(), description: z.string(), location: z.string().optional() },
      },
      async (a) => {
        calls.push({ tool: 'CreatePersonalTime', args: a });
        const status = opts.refusePersonalTime?.(a) ?? null;
        if (status) return refused(status);
        const { eventId: _eventId, ...entry } = a;
        const personalTimeId = `pt-${calls.length}`;
        schedule.personalTime.push({ ...entry, personalTimeId });
        if (opts.lagReads) unseen.set(personalTimeId, opts.lagReads);
        return done();
      },
    );
    server.registerTool('DeletePersonalTime', { description: 'Deletes personal time', inputSchema: { eventId: z.string(), personalTimeId: z.string() } }, async (a) => {
      calls.push({ tool: 'DeletePersonalTime', args: a });
      const k = schedule.personalTime.findIndex((p) => p.personalTimeId === a.personalTimeId);
      if (k < 0) return refused(404);
      schedule.personalTime.splice(k, 1);
      return done();
    });
    server.registerTool('ReserveSessions', { description: 'Reserves seats', inputSchema: { eventId: z.string(), sessionIds: z.array(z.string()) } }, async (a) => {
      calls.push({ tool: 'ReserveSessions', args: a });
      return json({ result: { successful: a.sessionIds, failed: [] } });
    });
    return real;
  };

  /** A fresh linked transport per client connection (the agent reconnects each turn). */
  const transport = () => {
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    void make().connect(serverSide);
    return client;
  };

  return { calls, schedule, transport };
}
