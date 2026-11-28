import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  type BaseModelConfig,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
} from '@strands-agents/sdk';
import { NS, fakeEventsMcp } from './support/fake-events-mcp';
import { EventsClient, defaultPlanRequest, emptyProfile, zonedToEpoch, type Commitment } from '@auto-invent/core';
import { Auth } from '../src/auth';
import { AttendeeMemory } from '../src/agent/memory';
import { Concierge } from '../src/agent/concierge';
import { CatalogService } from '../src/catalog-service';
import { loadWorld } from '../src/data';
import { Hub } from '../src/hub';
import { Llm } from '../src/llm';
import { Store } from '../src/store';

type Step = { tool: string; input: Record<string, unknown> } | { text: string };

/** A scripted stand-in for Claude, so the real Strands agent loop runs without Bedrock. */
class ScriptedModel extends Model<BaseModelConfig> {
  private cfg: BaseModelConfig = { modelId: 'scripted' };
  calls = 0;
  seen: Message[][] = [];
  toolNames: string[][] = [];
  constructor(private readonly steps: Step[]) {
    super();
  }
  updateConfig(c: BaseModelConfig) {
    this.cfg = { ...this.cfg, ...c };
  }
  getConfig() {
    return this.cfg;
  }
  async *stream(messages: Message[], options?: StreamOptions): AsyncIterable<ModelStreamEvent> {
    this.seen.push(structuredClone(messages.map((m) => JSON.parse(JSON.stringify(m)))) as Message[]);
    this.toolNames.push((options?.toolSpecs ?? []).map((t) => t.name));
    const step = this.steps[Math.min(this.calls++, this.steps.length - 1)]!;
    yield new ModelMessageStartEvent({ type: 'modelMessageStartEvent', role: 'assistant' });
    if ('tool' in step) {
      yield new ModelContentBlockStartEvent({ type: 'modelContentBlockStartEvent', start: { type: 'toolUseStart', name: step.tool, toolUseId: `t${this.calls}` } });
      yield new ModelContentBlockDeltaEvent({ type: 'modelContentBlockDeltaEvent', delta: { type: 'toolUseInputDelta', input: JSON.stringify(step.input) } });
      yield new ModelContentBlockStopEvent({ type: 'modelContentBlockStopEvent' });
      yield new ModelMessageStopEvent({ type: 'modelMessageStopEvent', stopReason: 'toolUse' });
    } else {
      yield new ModelContentBlockStartEvent({ type: 'modelContentBlockStartEvent' });
      yield new ModelContentBlockDeltaEvent({ type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: step.text } });
      yield new ModelContentBlockStopEvent({ type: 'modelContentBlockStopEvent' });
      yield new ModelMessageStopEvent({ type: 'modelMessageStopEvent', stopReason: 'endTurn' });
    }
  }
}

async function setup(steps: Step[], extra: { mcpTransport?: () => never; commitments?: Commitment[] } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ai-agent-'));
  const store = new Store(home);
  const world = await loadWorld();
  const catalog = new CatalogService('demo', store, new EventsClient(), new Hub());
  const profile = { ...emptyProfile(), services: ['AWS Lambda', 'Amazon EventBridge'], topics: ['Serverless Compute'], levels: [300, 400] };
  await store.write('demo-state.json', {
    profile,
    request: { ...defaultPlanRequest({ days: ['2026-11-30', '2026-12-01', '2026-12-02'], hotelId: 'flamingo' }), commitments: extra.commitments ?? [] },
  });
  const memory = new AttendeeMemory('demo', home);
  const model = new ScriptedModel(steps);
  const { commitments: _c, ...rest } = extra;
  const concierge = new Concierge({ mode: 'demo', llm: new Llm(), memory, store, catalog, world, auth: new Auth(store, 8485), model, ...rest });
  return { concierge, memory, model, world, home };
}

describe('concierge (Strands agent loop with a scripted model)', () => {
  it('turns "dinner at Wynn" into a proposal and remembers the preference', async () => {
    const { concierge, memory, model, world } = await setup([
      { tool: 'propose_add_commitment', input: { title: 'Dinner with Octank', date: '2026-12-01', start: '19:00', placeId: 'wynn', kind: 'event' } },
      { tool: 'add_memory', input: { entries: ['# People to meet\n- Dinner with the Octank team on Tuesday'] } },
      { text: 'Dinner at Wynn is ready to review: you’ll walk over at 6:40pm.' },
    ]);
    const now = zonedToEpoch('2026-12-01', '10:00', world.tz);
    const r = await concierge.ask('I have dinner with Octank at Wynn 7pm Tuesday', { now, here: 'venetian' });

    expect(r.reply).toMatch(/ready to review/);
    expect(r.tools).toEqual(expect.arrayContaining(['propose_add_commitment', 'add_memory']));
    expect(r.proposals).toHaveLength(1);
    const tue = r.proposals[0]!.week.days.find((d) => d.date === '2026-12-01')!;
    expect(tue.items.some((i) => i.kind === 'commitment' && i.placeId === 'wynn')).toBe(true);
    expect(r.proposals[0]!.request?.commitments).toHaveLength(1);

    // The tool result reached the model on the next turn.
    const second = JSON.stringify(model.seen[1]);
    expect(second).toMatch(/Proposal ready for the attendee to review/);
    // The context line tells the model when and where the attendee is.
    expect(JSON.stringify(model.seen[0])).toMatch(/\[context\] Now: Tuesday/);

    const mem = await memory.list();
    expect(mem.some((m) => m.topic === 'People to meet' && m.facts.some((f) => f.includes('Octank')))).toBe(true);
  });

  it('keeps several evening events as options for one slot, and switches between them', async () => {
    const { concierge, world } = await setup([
      {
        tool: 'propose_event_options',
        input: {
          options: [
            { title: 'Partner happy hour', date: '2026-12-01', start: '18:00', end: '20:00', placeId: 'wynn' },
            { title: 'Community meetup', date: '2026-12-01', start: '18:30', end: '21:00', placeId: 'venetian', kind: 'party' },
          ],
          main: 0,
        },
      },
      { text: 'Both are on your list; the happy hour is the main pick.' },
    ]);
    const now = zonedToEpoch('2026-12-01', '10:00', world.tz);
    const r = await concierge.ask('I signed up for two things Tuesday evening', { now });
    expect(r.proposals).toHaveLength(1);
    const commitments = r.proposals[0]!.request!.commitments;
    expect(commitments.map((c) => [c.title, !!c.standby])).toEqual([
      ['Partner happy hour', false],
      ['Community meetup', true],
    ]);
    const tue = r.proposals[0]!.week.days.find((d) => d.date === '2026-12-01')!;
    expect(tue.items.filter((i) => i.kind === 'commitment').map((i) => i.kind === 'commitment' && i.title)).toEqual(['Partner happy hour']);
    expect(r.proposals[0]!.week.conflicts).toEqual([]);
  });

  it('switches the pick for a slot, and leaves the other days alone', async () => {
    const tz = 'America/Los_Angeles';
    const commitments: Commitment[] = [
      { id: 'a', title: 'Partner happy hour', start: zonedToEpoch('2026-12-01', '18:00', tz), end: zonedToEpoch('2026-12-01', '20:00', tz), placeId: 'wynn', kind: 'event', group: 'a' },
      { id: 'b', title: 'Community meetup', start: zonedToEpoch('2026-12-01', '18:30', tz), end: zonedToEpoch('2026-12-01', '21:00', tz), placeId: 'venetian', kind: 'event', group: 'a', standby: true },
    ];
    const { concierge, world } = await setup([{ tool: 'get_day_plan', input: { date: '2026-12-01' } }, { tool: 'propose_choose_option', input: { id: 'b' } }, { text: 'Ready to review.' }], { commitments });
    const r = await concierge.ask('Go to the meetup instead', { now: zonedToEpoch('2026-12-01', '10:00', world.tz) });
    const p = r.proposals[0]!;
    expect(p.request!.commitments.map((c) => [c.id, !!c.standby])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    const titles = (date: string) => p.week.days.find((d) => d.date === date)!.items.flatMap((i) => (i.kind === 'commitment' ? [i.title] : []));
    expect(titles('2026-12-01')).toEqual(['Community meetup']);
    // Only Tuesday was re-planned: no session anywhere else moved.
    expect(p.diff.added.concat(p.diff.dropped).every((id) => p.week.days.find((d) => d.date === '2026-12-01')!.items.some((i) => i.kind === 'session' && i.sessionId === id))).toBe(true);
  });

  it('adds a second party that starts at the same time and property as another option, and proposes nothing for a repeat', async () => {
    const tz = 'America/Los_Angeles';
    const first: Commitment = { id: 'h', title: 'AnyCompany after-hours party at the Rooftop Bar', start: zonedToEpoch('2026-11-30', '19:30', tz), end: zonedToEpoch('2026-11-30', '22:30', tz), placeId: 'venetian', kind: 'party' };
    const { concierge, model, world } = await setup(
      [
        { tool: 'propose_add_commitment', input: { title: 'Example Corp welcome party at Café Lumière', date: '2026-11-30', start: '19:30', end: '21:30', placeId: 'venetian', kind: 'party' } },
        { tool: 'propose_add_commitment', input: { title: 'AnyCompany after-hours party at the Rooftop Bar', date: '2026-11-30', start: '19:30', end: '22:30', placeId: 'venetian', kind: 'party' } },
        { text: 'The second party is ready to review as an option.' },
      ],
      { commitments: [first] },
    );
    const r = await concierge.ask('Also the Example Corp party Monday at 7:30', { now: zonedToEpoch('2026-11-30', '10:00', world.tz) });
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]!.title).toMatch(/Example Corp welcome party.*another option.*AnyCompany/);
    expect(r.proposals[0]!.request!.commitments.map((c) => [c.title.split(' ')[0], !!c.standby])).toEqual([
      ['AnyCompany', false],
      ['Example', true],
    ]);
    // The repeat was turned down, and the model was told why.
    expect(JSON.stringify(model.seen[model.seen.length - 1])).toMatch(/already on the plan/);
  });

  it('keeps the venue inside the property, flags an event that has none, and can fill it in later', async () => {
    const tz = 'America/Los_Angeles';
    const bare: Commitment = { id: 'bare', title: 'Partner dinner', start: zonedToEpoch('2026-12-01', '19:00', tz), end: zonedToEpoch('2026-12-01', '21:00', tz), placeId: 'wynn', kind: 'event' };
    const { concierge, model, world } = await setup(
      [
        { tool: 'propose_add_commitment', input: { title: 'After-hours party', date: '2026-11-30', start: '19:30', end: '22:30', placeId: 'venetian', room: 'Rooftop Bar', kind: 'party' } },
        { tool: 'get_day_plan', input: { date: '2026-12-01' } },
        { tool: 'propose_event_venue', input: { commitmentId: 'bare', room: 'Steakhouse, Table 12' } },
        { text: 'Both are ready to review.' },
      ],
      { commitments: [bare] },
    );
    const r = await concierge.ask('Party at the Rooftop Bar in the Venetian Monday 7:30 to 10:30. The dinner is at the steakhouse, table 12.', { now: zonedToEpoch('2026-11-30', '10:00', world.tz) });
    expect(r.proposals[0]!.title).toBe('Add “After-hours party” at Rooftop Bar, The Venetian');
    expect(r.proposals[0]!.request!.commitments.find((c) => c.title === 'After-hours party')).toMatchObject({ placeId: 'venetian', room: 'Rooftop Bar' });
    // The plan the model read said the dinner had no venue yet.
    expect(JSON.stringify(model.seen)).toMatch(/Partner dinner @ Wynn \(venue or room not set\)/);
    expect(r.proposals[1]!.title).toBe('“Partner dinner” is at Steakhouse, Table 12, Wynn');
    expect(r.proposals[1]!.request!.commitments.find((c) => c.id === 'bare')!.room).toBe('Steakhouse, Table 12');
    expect(r.proposals[1]!.diff).toMatchObject({ added: [], dropped: [] });
  });

  it('reuses an event already on the plan when it becomes one of the options', async () => {
    const { concierge, world } = await setup([
      {
        tool: 'propose_event_options',
        input: {
          options: [
            { title: 'Vendor evening', date: '2026-11-30', start: '18:00', end: '21:00', placeId: 'venetian' },
            { title: 'Welcome reception', date: '2026-11-30', start: '17:45', end: '19:00', placeId: 'venetian' },
          ],
          main: 0,
        },
      },
      { text: 'Ready to review.' },
    ], { commitments: [{ id: 'c-welcome', title: 'Welcome reception', start: zonedToEpoch('2026-11-30', '17:45', 'America/Los_Angeles'), end: zonedToEpoch('2026-11-30', '19:00', 'America/Los_Angeles'), placeId: 'venetian', kind: 'event' }] });
    const r = await concierge.ask('Add the vendor evening Monday; I also have the welcome reception', { now: zonedToEpoch('2026-11-30', '10:00', world.tz) });
    const commitments = r.proposals[0]!.request!.commitments;
    expect(commitments.filter((c) => c.title === 'Welcome reception')).toHaveLength(1);
    expect(commitments.find((c) => c.title === 'Welcome reception')).toMatchObject({ id: 'c-welcome', standby: true });
    expect(r.proposals[0]!.week.conflicts).toEqual([]);
  });

  it('keeps the conversation across agent instances (session persistence)', async () => {
    const { concierge, model, world } = await setup([{ text: 'Noted.' }]);
    const now = zonedToEpoch('2026-12-01', '10:00', world.tz);
    await concierge.ask('Remember that I like chalk talks', { now });
    await concierge.ask('What did I just say?', { now });
    const lastCall = JSON.stringify(model.seen[model.seen.length - 1]);
    expect(lastCall).toMatch(/I like chalk talks/);
  });

  it('forgets the conversation when it is cleared, but not what it remembers about the attendee', async () => {
    const { concierge, memory, model, world } = await setup([{ text: 'Noted.' }]);
    const now = zonedToEpoch('2026-12-01', '10:00', world.tz);
    await memory.remember('Preferences', 'Prefers hands-on sessions');
    await concierge.ask('The codeword is pineapple', { now });
    await concierge.reset();
    await concierge.ask('Hello again', { now });
    expect(JSON.stringify(model.seen[model.seen.length - 1])).not.toMatch(/pineapple/);
    expect((await memory.list()).some((m) => m.facts.some((f) => f.includes('hands-on')))).toBe(true);
  });

  it('never lets the agent reserve seats', async () => {
    const { concierge, world } = await setup([
      { tool: `${NS}ReserveSessions`, input: { eventId: 'reinvent2026', sessionIds: ['X'] } },
      { text: 'I can’t reserve for you; tap Reserve in the app.' },
    ]);
    const r = await concierge.ask('reserve it for me', { now: zonedToEpoch('2026-12-01', '10:00', world.tz) });
    expect(r.proposals).toHaveLength(0);
    expect(r.reply).toMatch(/tap Reserve/);
  });

  it('answers from memory stores injected into the turn', async () => {
    const { concierge, memory, model, world } = await setup([{ text: 'Got it.' }]);
    await memory.remember('Walking preferences', 'Avoids walking outdoors after 8pm; prefers the monorail at night');
    await concierge.ask('How should I get back after dinner, given walking at night?', { now: zonedToEpoch('2026-12-01', '21:00', world.tz) });
    expect(JSON.stringify(model.seen[0])).toMatch(/monorail at night/);
  });
});

describe('concierge + the official Events MCP server', () => {
  const at = (world: { tz: string }) => ({ now: zonedToEpoch('2026-12-01', '10:00', world.tz), here: 'venetian' });

  it('offers the MCP read and write tools, never reserve/cancel or the bulk catalog', async () => {
    const mcp = fakeEventsMcp();
    const { concierge, model, world } = await setup([{ text: 'Hi.' }], { mcpTransport: mcp.transport as never });
    await concierge.ask('hello', at(world));
    const names = model.toolNames[0]!;
    expect(names).toEqual(expect.arrayContaining([`${NS}GetSchedule`, `${NS}GetSession`, `${NS}AssociateFavorites`, `${NS}CreatePersonalTime`]));
    expect(names).not.toContain(`${NS}ReserveSessions`);
    expect(names).not.toContain(`${NS}ListSessions`);
  });

  it('reads the official schedule through MCP', async () => {
    const mcp = fakeEventsMcp();
    const { concierge, model, world } = await setup(
      [{ tool: `${NS}GetSchedule`, input: { eventId: 'reinvent2026' } }, { text: 'You have one reservation and one favorite.' }],
      { mcpTransport: mcp.transport as never },
    );
    const r = await concierge.ask('what have I reserved?', at(world));
    expect(mcp.calls.map((c) => c.tool)).toEqual(['GetSchedule']);
    expect(JSON.stringify(model.seen[1])).toMatch(/DMO-SVL301/);
    expect(r.approvals).toHaveLength(0);
    expect(r.tools).toContain(`${NS}GetSchedule`);
  });

  it('pauses a schedule write for approval, then runs it through MCP once approved', async () => {
    const mcp = fakeEventsMcp();
    const write = {
      eventId: 'reinvent2026',
      startDateTime: '2026-12-01T19:00:00',
      endDateTime: '2026-12-01T20:30:00',
      title: 'Dinner with Octank',
      description: 'Added by auto:Invent',
      location: 'Wynn',
    };
    const { concierge, world } = await setup(
      [{ tool: `${NS}CreatePersonalTime`, input: write }, { text: 'Added dinner at Wynn to your re:Invent schedule.' }],
      { mcpTransport: mcp.transport as never },
    );
    const first = await concierge.ask('put my Octank dinner on my re:Invent schedule', at(world));
    expect(first.approvals).toHaveLength(1);
    expect(first.approvals[0]!.summary).toMatch(/Dinner with Octank.*Tue 7pm–8:30pm at Wynn/);
    expect(mcp.calls.filter((c) => c.tool === 'CreatePersonalTime')).toHaveLength(0);

    const done = await concierge.answer({ [first.approvals[0]!.id]: true });
    expect(mcp.calls.filter((c) => c.tool === 'CreatePersonalTime')).toHaveLength(1);
    expect(mcp.schedule.personalTime[0]).toMatchObject({ title: 'Dinner with Octank', location: 'Wynn' });
    expect(done.reply).toMatch(/Added dinner/);
    expect(done.approvals).toHaveLength(0);
  });

  it('does nothing when the attendee declines, and tells the model', async () => {
    const mcp = fakeEventsMcp();
    const { concierge, model, world } = await setup(
      [{ tool: `${NS}AssociateFavorites`, input: { eventId: 'reinvent2026', sessionIds: ['DMO-SEC331-R'] } }, { text: 'No problem, I left your favorites alone.' }],
      { mcpTransport: mcp.transport as never },
    );
    const first = await concierge.ask('favorite the IAM workshop', at(world));
    expect(first.approvals[0]!.summary).toMatch(/favorites/);
    await concierge.answer({ [first.approvals[0]!.id]: false });
    expect(mcp.calls.filter((c) => c.tool === 'AssociateFavorites')).toHaveLength(0);
    expect(JSON.stringify(model.seen[model.seen.length - 1])).toMatch(/declined/);
  });

  it('suggests reservations as one-tap buttons instead of reserving', async () => {
    const mcp = fakeEventsMcp();
    const { concierge, world } = await setup(
      [{ tool: 'suggest_reservation', input: { sessionId: 'DMO-SEC331-R' } }, { text: 'Tap Reserve to grab a seat.' }],
      { mcpTransport: mcp.transport as never },
    );
    const r = await concierge.ask('can you get me into the IAM workshop?', at(world));
    expect(r.reservations).toEqual(['DMO-SEC331-R']);
    expect(mcp.calls.some((c) => c.tool === 'ReserveSessions')).toBe(false);
  });
});
