import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Agent,
  BeforeToolCallEvent,
  FileStorage,
  InterruptResponseContent,
  McpClient,
  SessionManager,
  SlidingWindowConversationManager,
  type AgentResult,
  type McpTransport,
  type Model,
} from '@strands-agents/sdk';
import { formatTime, fromPersonalTimeString, localDate, type Proposal, type World } from '@auto-invent/core';
import type { Auth } from '../auth';
import { bareToolName, toolMatcher } from '../events-mcp';
import type { CatalogService } from '../catalog-service';
import { EVENTS_MCP_URL } from '../config';
import type { Llm } from '../llm';
import { planningContext } from '../planning';
import type { Store } from '../store';
import type { AttendeeMemory } from './memory';
import { plannerTools, type TurnContext } from './tools';

/** Events MCP tools the concierge may use. Reads run freely; writes pause for approval. */
export const MCP_READ_TOOLS = ['ListEvents', 'GetEvent', 'GetSession', 'GetSchedule'];
export const MCP_WRITE_TOOLS = ['AssociateFavorites', 'DisassociateFavorite', 'CreatePersonalTime', 'UpdatePersonalTime', 'DeletePersonalTime'];
/** Never available to the model: reserving and cancelling are actions the attendee confirms in the app. */
const MCP_BLOCKED_TOOLS = ['ReserveSessions', 'CancelReservation', 'ListSessions'];

export const SYSTEM_PROMPT = `You are auto:Invent, a logistics co-pilot for one attendee at AWS re:Invent 2026 in Las Vegas (Nov 30 – Dec 4, America/Los_Angeles).

How you work:
- Each message starts with a [context] line: the current time, where the attendee is, the day they're viewing and their hotel. Trust it.
- Use your tools for anything about the plan, sessions, travel or timing. Never invent session ids, times or places; ids come from tools.
- The attendee's official re:Invent schedule lives on the official re:Invent Events MCP server. Its tools are namespaced, with names ending in ___GetSchedule, ___GetSession, ___GetEvent, ___ListEvents, ___AssociateFavorites, ___DisassociateFavorite, ___CreatePersonalTime, ___UpdatePersonalTime and ___DeletePersonalTime; always pass eventId "reinvent2026". Read the schedule (___GetSchedule) and session details (___GetSession) whenever the question is about what they've reserved, favorited or blocked out, and before suggesting schedule changes.
- To put something on their official schedule, use ___AssociateFavorites for sessions and ___CreatePersonalTime for meetings, travel or personal blocks (get start and end values from api_time; include a location). A block must last at least 10 minutes. In its title, description and location never use square brackets, and write "and", "percent" and "plus" as words: the schedule refuses or cuts off text at those symbols. The attendee approves every write in the app before it runs; if they decline, accept it and move on.
- A write to the official schedule worked only if its result carries no "httpStatus" of 400 or more. If it does, the schedule refused it: tell the attendee it was not added and what the message says. Never report a refused write as done.
- Attendees often hold several things for one time: evening events they signed up for at once, or a reserved session that clashes with a meeting. Keep them all: one is the pick the plan and its travel route to, the rest are set aside (propose_event_options, or propose_add_commitment for one more). Switch the pick with propose_choose_option. Never drop or cancel one silently.
- A property is not a location: each one holds dozens of venues and rooms. When the attendee names where inside it an event is (a restaurant, club, ballroom, room number), pass it as "room". If they don't, add the event anyway, then ask once where in the property it is; set it with propose_event_venue.
- A change to one day only re-plans that day.
- You can't see whether a proposal was applied. Before saying what is or isn't on the plan, and whenever the attendee says a change didn't show up, call get_day_plan and go by what it shows. Never tell them a proposal is still waiting, or done, on a guess. If it isn't there, propose it again.
- To change the auto:Invent plan itself (days, commitments, preferences, must-sees), use a propose_* tool. Proposals are shown as a diff to approve; never say a change is done, say it's ready to review.
- You cannot reserve or cancel seats. If a reservation would help, call suggest_reservation so the attendee gets a Reserve button they confirm.
- Getting around: walk, re:Invent shuttle between venues and to re:Play, monorail (free with badge), and a cab only when truly necessary. Travel times are estimates.
- Memory: relevant facts about the attendee are provided to you; use them. When the attendee states a durable preference, constraint, person to meet or strong like/dislike, store it with add_memory as a short fact under a clear topic heading. Never store resume text, contact details or anything sensitive.
- Replies are read on a phone on the Strip: at most three short sentences, plain language, times like "2:10pm". Lead with the answer or the next action.`;

export type Approval = { id: string; tool: string; summary: string };
export type ConciergeReply = { reply: string; proposals: Proposal[]; tools: string[]; approvals: Approval[]; reservations: string[] };

type Run = { agent: Agent; mcp: McpClient | null; turn: TurnContext; used: Set<string>; approvals: Approval[] };

/**
 * The concierge agent, built on the Strands Agents SDK: Claude on Bedrock, our planner tools,
 * the official Events MCP server (reads free, writes approved by the attendee through Strands
 * interrupts), local memory (FileMemoryStore) and a persisted conversation (SessionManager).
 */
export class Concierge {
  private queue: Promise<unknown> = Promise.resolve();
  /** A run paused on an approval, kept in memory until the attendee answers. */
  private paused: Run | null = null;

  constructor(
    private readonly d: {
      mode: 'real' | 'demo';
      llm: Llm;
      memory: AttendeeMemory;
      store: Store;
      catalog: CatalogService;
      world: World;
      auth: Auth;
      /** Test seams: a scripted model, and an MCP transport instead of the live server. */
      model?: Model;
      mcpTransport?: () => McpTransport;
    },
  ) {}

  get available(): boolean {
    return !!this.d.model || this.d.llm.available;
  }

  get pendingApprovals(): Approval[] {
    return this.paused?.approvals ?? [];
  }

  ask(message: string, at: { now: number; here?: string; day?: string }): Promise<ConciergeReply> {
    return this.serial(async () => {
      // A new message while an approval is pending declines it, so the conversation stays valid.
      if (this.paused) await this.resume(this.paused, Object.fromEntries(this.paused.approvals.map((a) => [a.id, false])));
      return this.turn(message, at);
    });
  }

  /** The attendee's answers to pending approvals: interrupt id → approved. */
  answer(decisions: Record<string, boolean>): Promise<ConciergeReply> {
    return this.serial(async () => {
      if (!this.paused) return empty('Nothing is waiting for your approval.');
      return this.resume(this.paused, decisions);
    });
  }

  /**
   * Forget the conversation (memory is cleared separately). It waits for a turn in flight, and
   * a change still waiting for approval is dropped without being made.
   */
  reset(): Promise<void> {
    return this.serial(async () => {
      await this.paused?.mcp?.disconnect().catch(() => undefined);
      this.paused = null;
      await rm(join(this.d.memory.baseDir, 'sessions'), { recursive: true, force: true });
    });
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(job);
    this.queue = run;
    return run;
  }

  private async turn(message: string, at: { now: number; here?: string; day?: string }): Promise<ConciergeReply> {
    const { world } = this.d;
    const plan = await planningContext(this.d.mode, this.d.store, this.d.catalog, world);
    if (!plan.saved.profile || !plan.saved.request) return empty('Build your week first, then I can help you change it.');
    const here = at.here ?? plan.saved.request.hotelId;
    const turn: TurnContext = {
      now: at.now,
      here,
      day: at.day ?? localDate(at.now, world.tz),
      world,
      ctx: plan.ctx,
      catalog: plan.catalog,
      week: plan.week,
      profile: plan.saved.profile,
      request: plan.saved.request,
      ...(plan.saved.llmHints ? { hints: plan.saved.llmHints } : {}),
      proposals: [],
      reservations: [],
    };

    const mcp = await this.eventsMcp();
    const model = this.d.model ?? this.d.llm.bedrock('smart', 1500);
    const extraction = this.d.model ? undefined : this.d.llm.bedrock('fast', 800);
    const agent = new Agent({
      name: 'auto:Invent concierge',
      model,
      systemPrompt: SYSTEM_PROMPT,
      tools: [...plannerTools(() => turn), ...(mcp ? [mcp] : [])],
      printer: false,
      memoryManager: this.d.memory.manager(extraction),
      sessionManager: new SessionManager({ storage: { snapshot: new FileStorage(join(this.d.memory.baseDir, 'sessions')) }, sessionId: 'concierge' }),
      conversationManager: new SlidingWindowConversationManager({ windowSize: 30 }),
    });

    const run: Run = { agent, mcp, turn, used: new Set(), approvals: [] };
    agent.addHook(BeforeToolCallEvent, (e) => {
      const name = e.toolUse.name;
      run.used.add(name);
      const bare = bareToolName(name);
      // Belt and braces for the attendee-only rule, even though these tools are filtered out.
      if (MCP_BLOCKED_TOOLS.includes(bare) || /reserve|cancelreservation/i.test(bare)) {
        e.cancel = 'Reserving and cancelling are actions the attendee confirms in the app. Use suggest_reservation instead.';
        return;
      }
      if (MCP_WRITE_TOOLS.includes(bare)) {
        // Strands human-in-the-loop: pause the run until the attendee approves this write.
        const answer = e.interrupt<{ approved?: boolean } | boolean>({
          name: 'approve-schedule-change',
          reason: { tool: bare, summary: this.summarize(bare, e.toolUse.input as Record<string, unknown>, turn) },
        });
        const approved = typeof answer === 'boolean' ? answer : !!answer?.approved;
        if (!approved) e.cancel = 'The attendee declined this change to their re:Invent schedule.';
      }
    });

    const hotel = world.places.get(plan.saved.request.hotelId)?.name ?? plan.saved.request.hotelId;
    const context = `[context] Now: ${new Date(at.now).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: world.tz })}, ${formatTime(at.now, world.tz)}. At: ${world.places.get(here)?.name ?? here} (${here}). Viewing: ${turn.day}. Hotel: ${hotel}.`;
    try {
      return await this.settle(run, await agent.invoke(`${context}\n${message}`, { limits: { turns: 10 } }));
    } catch (err) {
      await mcp?.disconnect().catch(() => undefined);
      throw err;
    }
  }

  private async resume(run: Run, decisions: Record<string, boolean>): Promise<ConciergeReply> {
    const responses = run.approvals.map((a) => new InterruptResponseContent({ interruptId: a.id, response: { approved: decisions[a.id] === true } }));
    run.approvals = [];
    run.turn.proposals = [];
    run.turn.reservations = [];
    return this.settle(run, await run.agent.invoke(responses, { limits: { turns: 10 } }));
  }

  private async settle(run: Run, result: AgentResult): Promise<ConciergeReply> {
    const base = { proposals: run.turn.proposals, tools: [...run.used], reservations: [...new Set(run.turn.reservations)] };
    if (result.stopReason === 'interrupt' && result.interrupts?.length) {
      run.approvals = result.interrupts.map((i) => {
        const reason = (i.reason ?? {}) as { tool?: string; summary?: string };
        return { id: i.id, tool: reason.tool ?? i.name, summary: reason.summary ?? `Approve ${reason.tool ?? i.name}?` };
      });
      this.paused = run;
      return { ...base, reply: textOf(result) || 'I need your OK before I change your re:Invent schedule.', approvals: run.approvals };
    }
    this.paused = null;
    await run.mcp?.disconnect().catch(() => undefined);
    return { ...base, reply: textOf(result) || 'Done.', approvals: [] };
  }

  /** The official Events MCP server, with the attendee's token (fresh each turn). */
  private async eventsMcp(): Promise<McpClient | null> {
    const common = {
      // The live server namespaces tool names, so match on the operation name at the end.
      toolFilters: { allowed: [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS].map(toolMatcher), rejected: MCP_BLOCKED_TOOLS.map(toolMatcher) },
      continueOnError: true,
      applicationName: 'auto-invent',
      applicationVersion: '0.1.0',
    };
    if (this.d.mcpTransport) return new McpClient({ ...common, transport: this.d.mcpTransport() });
    if (this.d.mode !== 'real') return null;
    const token = await this.d.auth.getAccessToken();
    if (!token) return null;
    return new McpClient({ ...common, url: EVENTS_MCP_URL, headers: { Authorization: `Bearer ${token}` } });
  }

  /** Plain-language description of a schedule write, for the approval card. */
  private summarize(tool: string, input: Record<string, unknown>, turn: TurnContext): string {
    const tz = this.d.world.tz;
    const title = (id: unknown) => turn.catalog.byId.get(String(id))?.title ?? String(id);
    const when = (s: unknown, e: unknown) => {
      if (typeof s !== 'string') return '';
      const a = fromPersonalTimeString(s, tz);
      const day = new Date(a).toLocaleDateString('en-US', { weekday: 'short', timeZone: tz });
      return `${day} ${formatTime(a, tz)}${typeof e === 'string' ? `–${formatTime(fromPersonalTimeString(e, tz), tz)}` : ''}`;
    };
    switch (tool) {
      case 'AssociateFavorites': {
        const ids = Array.isArray(input.sessionIds) ? input.sessionIds : [];
        return `Add ${ids.length === 1 ? `“${title(ids[0])}”` : `${ids.length} sessions (${ids.map(title).join('; ')})`} to your re:Invent favorites`;
      }
      case 'DisassociateFavorite':
        return `Remove “${title(input.sessionId)}” from your re:Invent favorites`;
      case 'CreatePersonalTime':
        return `Add “${String(input.title ?? 'Personal time')}”, ${when(input.startDateTime, input.endDateTime)}${input.location ? ` at ${String(input.location)}` : ''}, to your re:Invent schedule`;
      case 'UpdatePersonalTime':
        return `Change “${String(input.title ?? 'a personal time block')}” to ${when(input.startDateTime, input.endDateTime)} on your re:Invent schedule`;
      case 'DeletePersonalTime':
        return 'Delete a personal time block from your re:Invent schedule';
      default:
        return `Run ${tool} on your re:Invent schedule`;
    }
  }
}

function empty(reply: string): ConciergeReply {
  return { reply, proposals: [], tools: [], approvals: [], reservations: [] };
}

function textOf(result: AgentResult): string {
  return result.lastMessage.content
    .map((b) => (b.type === 'textBlock' ? (b as { text: string }).text : ''))
    .join('\n')
    .trim();
}
