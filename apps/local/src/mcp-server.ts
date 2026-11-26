import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  EventsClient,
  findMeetingSlot,
  formatTime,
  planLeg,
  whatNow,
  zonedToEpoch,
  type PlanItem,
  type World,
} from '@auto-invent/core';
import { Auth } from './auth';
import { CatalogService } from './catalog-service';
import { ALLOWED_PORTS } from './config';
import { loadWorld } from './data';
import { Hub } from './hub';
import { planningContext } from './planning';
import { Store } from './store';

/**
 * auto:Invent as an MCP server (stdio). Exposes the planner's logistics tools so attendees can
 * use them from Claude Code or Kiro alongside the official awsevents MCP server. It reuses
 * the local app's catalog cache, sign-in and saved plan.
 */
export async function runMcpServer(mode: 'real' | 'demo'): Promise<void> {
  const store = new Store();
  const auth = new Auth(store, ALLOWED_PORTS[0]!);
  await auth.load();
  const client = new EventsClient({ getAccessToken: () => auth.getAccessToken(), onUnauthorized: () => auth.refresh() });
  const catalogService = new CatalogService(mode, store, client, new Hub());
  const world = await loadWorld();
  const load = () => planningContext(mode, store, catalogService, world);

  const server = new McpServer({ name: 'auto-invent', version: '0.1.0' });
  const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });
  const tz = world.tz;
  const t = (ms: number) => formatTime(ms, tz);
  const placeName = (id: string | null | undefined) => (id ? world.places.get(id)?.name ?? id : 'wherever you are');

  server.registerTool(
    'list_places',
    { title: 'List campus places', description: 'Official re:Invent 2026 venues and hotels (with map numbers), plus the airport and re:Play grounds. Use these ids in other tools.' },
    async () => text([...world.places.values()].map((p) => `${p.id}: ${p.name}${p.officialNumber ? ` (#${p.officialNumber}, ${p.role})` : ''}`).join('\n')),
  );

  server.registerTool(
    'plan_day',
    {
      title: 'Show a day of my plan',
      description: 'The attendee’s saved auto:Invent plan for one day: sessions, travel legs with leave-by times, meals and commitments.',
      inputSchema: { date: z.string().describe('YYYY-MM-DD, e.g. 2026-12-01') },
    },
    async ({ date }) => {
      const { week, catalog } = await load();
      const day = week.days.find((d) => d.date === date);
      if (!day) return text(`No plan for ${date}. Plan days: ${week.days.map((d) => d.date).join(', ')}`);
      const rooms = new Map(week.request.commitments.map((c) => [c.id, c.room]));
      const line = (i: PlanItem) => (i.kind === 'commitment' && rooms.get(i.commitmentId) ? describe(i, catalog.byId, t, placeName).replace(/ @ /, ` @ ${rooms.get(i.commitmentId)}, `) : describe(i, catalog.byId, t, placeName));
      return text([...day.items.map(line), `Walking: ${day.stats.walkKm} km (~${day.stats.steps} steps)`, ...day.warnings].join('\n'));
    },
  );

  server.registerTool(
    'what_now',
    {
      title: 'What now?',
      description: 'Given the current time and where the attendee is, rank what is worth doing before their next fixed item.',
      inputSchema: {
        place: z.string().describe('Place id from list_places, e.g. "venetian"'),
        date: z.string().describe('YYYY-MM-DD'),
        time: z.string().describe('Local time HH:MM (America/Los_Angeles)'),
      },
    },
    async ({ place, date, time }) => {
      const { ctx, week, catalog } = await load();
      const opts = whatNow(ctx, week, zonedToEpoch(date, time, tz), place);
      return text(
        opts
          .map((o) => `${t(o.start)} ${o.title}${o.placeId ? ` @ ${placeName(o.placeId)}` : ''}${o.leg ? ` (${Math.round(o.leg.minutes)} min ${o.leg.mode})` : ''}: ${o.reason}${o.sessionId ? ` [${catalog.byId.get(o.sessionId)?.code ?? o.sessionId}]` : ''}`)
          .join('\n'),
      );
    },
  );

  server.registerTool(
    'plan_b',
    {
      title: 'Plan B for a session',
      description: 'Backups for a planned session that fit the same slot: repeats, walk-ups and nearby relevant sessions.',
      inputSchema: { sessionId: z.string() },
    },
    async ({ sessionId }) => {
      const { week, catalog } = await load();
      const item = week.days.flatMap((d) => d.items).find((i) => i.kind === 'session' && i.sessionId === sessionId);
      if (!item || item.kind !== 'session') return text(`${sessionId} isn't in the saved plan.`);
      if (!item.planB.length) return text('No backups fit this slot.');
      return text(item.planB.map((b) => `${catalog.byId.get(b.sessionId)?.title ?? b.sessionId} (${b.sessionId}): ${b.reason}`).join('\n'));
    },
  );

  server.registerTool(
    'travel_time',
    {
      title: 'Travel between two places',
      description: 'How to get between two campus places at a given time: walk, shuttle, monorail (free with badge), or a cab only when truly necessary.',
      inputSchema: { from: z.string(), to: z.string(), date: z.string(), time: z.string() },
    },
    async ({ from, to, date, time }) => {
      const { ctx } = await load();
      const leg = planLeg(world, from, to, zonedToEpoch(date, time, tz), ctx.req.travel);
      return text(`${leg.mode}: about ${Math.round(leg.minutes)} min (${leg.reason}). ${leg.steps.join(' → ')}. Estimates.`);
    },
  );

  server.registerTool(
    'find_meeting_slot',
    {
      title: 'Find a meeting slot',
      description: 'Rank windows on a day for a meeting of a given length by what they would displace in the plan plus travel.',
      inputSchema: {
        date: z.string(),
        durationMin: z.number().int().min(10).max(240),
        from: z.string().default('08:00'),
        to: z.string().default('18:00'),
        place: z.string().optional(),
      },
    },
    async ({ date, durationMin, from, to, place }) => {
      const { ctx, week } = await load();
      const slots = findMeetingSlot(ctx, week, {
        date,
        durationMin,
        from: zonedToEpoch(date, from, tz),
        to: zonedToEpoch(date, to, tz),
        ...(place ? { placeId: place } : {}),
      });
      return text(slots.map((s) => `${t(s.start)}–${t(s.end)}: ${s.explanation}`).join('\n') || 'No slot fits.');
    },
  );

  server.registerTool(
    'explain_session',
    { title: 'Why this session?', description: 'Why auto:Invent ranks a session the way it does for this attendee.', inputSchema: { sessionId: z.string() } },
    async ({ sessionId }) => {
      const { ctx, catalog } = await load();
      const s = catalog.byId.get(sessionId);
      const sc = ctx.scores.get(sessionId);
      if (!s || !sc) return text(`Unknown session ${sessionId}`);
      return text(`${s.title} (${s.code}), ${s.type}, ${s.levelLabel}, ${placeName(s.venueId)} ${t(s.start)}. Tier: ${sc.tier} (score ${sc.score.toFixed(2)}). ${sc.reasons.join('; ')}`);
    },
  );

  await server.connect(new StdioServerTransport());
}

function describe(
  i: PlanItem,
  byId: Map<string, { title: string; code: string }>,
  t: (ms: number) => string,
  place: (id: string | null | undefined) => string,
): string {
  switch (i.kind) {
    case 'session':
      return `${t(i.start)}–${t(i.end)} ${byId.get(i.sessionId)?.code ?? ''} ${byId.get(i.sessionId)?.title ?? i.sessionId} @ ${place(i.placeId)}${i.anchor ? ' [must-see]' : ''}${i.reserved ? ' [reserved]' : ''}`;
    case 'travel':
      return `${t(i.leaveBy)} leave → ${place(i.leg.to)} by ${i.leg.mode} (${Math.round(i.leg.minutes)} min)${i.leg.mode === 'cab' ? `: ${i.leg.reason}` : ''}`;
    case 'meal':
      return `${t(i.start)} ${i.boxed ? 'Boxed lunch' : i.meal} @ ${place(i.placeId)}`;
    case 'commitment':
      return `${t(i.start)}–${t(i.end)} ${i.title} @ ${place(i.placeId)}`;
    case 'program':
      return `${t(i.start)}–${t(i.end)} ${i.title}`;
    case 'hotel':
      return `${t(i.time)} ${i.at === 'leave' ? 'Leave' : 'Back at'} ${place(i.placeId)}`;
  }
}

export type { World };
