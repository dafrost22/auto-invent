import type { BulkResult, EventsClient, PersonalTimeInput, Schedule } from '@auto-invent/core';
import { EVENT_ID } from './config';
import type { EventsMcp } from './events-mcp';
import { MinutePacer } from './pacer';

export type Via = 'mcp' | 'rest';

/**
 * Every schedule read and write goes through the official Events MCP server first, with the
 * typed REST client as a per-operation fallback. Counts are kept so Settings (and the article)
 * can show which surface did the work. Reservations are not here: confirmed reserve stays REST.
 */
export class ScheduleGateway {
  readonly counts = { mcp: 0, rest: 0 };
  readonly log: Array<{ at: number; op: string; via: Via; note?: string }> = [];

  constructor(
    private readonly mcp: EventsMcp,
    private readonly rest: EventsClient,
    /** AssociateFavorites allows 30 sessions a minute, whichever surface carries it. */
    private readonly favoritesPace = new MinutePacer(30),
    /** Removals get the same budget, so re-syncing a changed plan never bursts. */
    private readonly unfavoritePace = new MinutePacer(30),
  ) {}

  private async both<T>(op: string, viaMcp: () => Promise<T>, viaRest: () => Promise<T>): Promise<{ value: T; via: Via }> {
    try {
      const value = await viaMcp();
      this.record(op, 'mcp');
      return { value, via: 'mcp' };
    } catch (err) {
      const value = await viaRest();
      this.record(op, 'rest', (err as Error).message.slice(0, 160));
      return { value, via: 'rest' };
    }
  }

  private record(op: string, via: Via, note?: string) {
    this.counts[via]++;
    this.log.push({ at: Date.now(), op, via, ...(note ? { note } : {}) });
    if (this.log.length > 50) this.log.shift();
  }

  async getSchedule(): Promise<{ value: Schedule; via: Via }> {
    return this.both(
      'GetSchedule',
      async () => normalizeSchedule(await this.mcp.call('GetSchedule', { eventId: EVENT_ID })),
      () => this.rest.getSchedule(EVENT_ID),
    );
  }

  async associateFavorites(sessionIds: string[]) {
    await this.favoritesPace.take(sessionIds.length);
    return this.both(
      'AssociateFavorites',
      async () => normalizeBulk(await this.mcp.call('AssociateFavorites', { eventId: EVENT_ID, sessionIds })),
      () => this.rest.associateFavorites(EVENT_ID, sessionIds),
    );
  }

  async disassociateFavorite(sessionId: string) {
    await this.unfavoritePace.take(1);
    return this.both(
      'DisassociateFavorite',
      async () => void (await this.mcp.call('DisassociateFavorite', { eventId: EVENT_ID, sessionId })),
      () => this.rest.disassociateFavorite(EVENT_ID, sessionId),
    );
  }

  async createPersonalTime(input: PersonalTimeInput) {
    return this.both(
      'CreatePersonalTime',
      async () => void (await this.mcp.call('CreatePersonalTime', { eventId: EVENT_ID, ...input })),
      () => this.rest.createPersonalTime(EVENT_ID, input),
    );
  }

  async deletePersonalTime(personalTimeId: string) {
    return this.both(
      'DeletePersonalTime',
      async () => void (await this.mcp.call('DeletePersonalTime', { eventId: EVENT_ID, personalTimeId })),
      () => this.rest.deletePersonalTime(EVENT_ID, personalTimeId),
    );
  }

  status() {
    return { ...this.mcp.status(), counts: { ...this.counts }, recent: this.log.slice(-10).reverse() };
  }
}

/** MCP tools may return the REST body (`{ schedule }`) or the object itself. */
export function normalizeSchedule(x: unknown): Schedule {
  const o = (x as { schedule?: Schedule })?.schedule ?? (x as Schedule);
  if (!o || !Array.isArray(o.reserved) || !Array.isArray(o.favorites) || !Array.isArray(o.personalTime)) {
    throw new Error('Unexpected GetSchedule result from MCP');
  }
  return o;
}

export function normalizeBulk(x: unknown): BulkResult {
  const o = (x as { result?: BulkResult })?.result ?? (x as BulkResult);
  if (!o || !Array.isArray(o.successful) || !Array.isArray(o.failed)) throw new Error('Unexpected bulk result from MCP');
  return o;
}
