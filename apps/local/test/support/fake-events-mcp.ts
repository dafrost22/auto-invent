import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

/**
 * An in-memory stand-in for the official Events MCP server (same tool names and REST-shaped
 * arguments), recording every call so tests can assert what the agent and app actually did.
 */
export const NS = 'AWSEventsPublicApi-Mcp-prod___';

export function fakeEventsMcp(opts: { favoritesArg?: string } = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const schedule = { reserved: ['DMO-SVL301'], favorites: ['DMO-AIM250'], personalTime: [] as Array<Record<string, unknown>> };
  const json = (x: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(x) }] });

  const make = () => {
    const real = new McpServer({ name: 'fake-awsevents', version: '1.0.0' });
    // Namespace tool names exactly like the live server ("AWSEventsPublicApi-Mcp-prod___GetSchedule").
    const server = { registerTool: ((name: string, ...rest: unknown[]) => (real.registerTool as (...a: unknown[]) => unknown)(`${NS}${name}`, ...rest)) as McpServer['registerTool'] };
    server.registerTool('ListEvents', { description: 'Lists events', inputSchema: {} }, async () => json({ items: [] }));
    server.registerTool('GetEvent', { description: 'Gets an event', inputSchema: { eventId: z.string() } }, async (a) => json({ event: { eventId: a.eventId } }));
    server.registerTool('GetSchedule', { description: "Gets the caller's schedule", inputSchema: { eventId: z.string() } }, async (a) => {
      calls.push({ tool: 'GetSchedule', args: a });
      return json({ schedule });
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
      return json({});
    });
    server.registerTool(
      'CreatePersonalTime',
      {
        description: 'Adds personal time',
        inputSchema: { eventId: z.string(), startDateTime: z.string(), endDateTime: z.string(), title: z.string(), description: z.string(), location: z.string().optional() },
      },
      async (a) => {
        calls.push({ tool: 'CreatePersonalTime', args: a });
        schedule.personalTime.push({ ...a, personalTimeId: `pt-${calls.length}` });
        return { content: [] };
      },
    );
    server.registerTool('DeletePersonalTime', { description: 'Deletes personal time', inputSchema: { eventId: z.string(), personalTimeId: z.string() } }, async (a) => {
      calls.push({ tool: 'DeletePersonalTime', args: a });
      return { content: [] };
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
