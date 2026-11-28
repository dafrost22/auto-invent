import { EventsApiError, samePersonalTime, type BulkResult, type EventsClient, type EventsErrorKind, type PersonalTimeInput, type Schedule } from '@auto-invent/core';
import { EVENT_ID } from './config';
import type { EventsMcp } from './events-mcp';
import { MinutePacer } from './pacer';

export type Via = 'mcp' | 'rest';

/**
 * Refusals that are the API's answer, not a problem with the MCP path: REST would say the same,
 * and re-sending a write that hit a server error could apply it twice.
 */
const FINAL: ReadonlySet<EventsErrorKind> = new Set(['validation', 'notRegistered', 'notFound', 'operationClosed', 'service']);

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
    private readonly sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {}

  /**
   * `done`: errors that mean the work is already done (a removal that finds nothing to remove),
   * so the call succeeds.
   */
  private async both<T>(op: string, viaMcp: () => Promise<T>, viaRest: () => Promise<T>, done?: (err: unknown) => boolean): Promise<{ value: T; via: Via }> {
    try {
      const value = await viaMcp();
      this.record(op, 'mcp');
      return { value, via: 'mcp' };
    } catch (err) {
      if (err instanceof EventsApiError && FINAL.has(err.kind)) {
        this.record(op, 'mcp', `refused (${err.status}): ${err.message}`.slice(0, 160));
        if (done?.(err)) return { value: undefined as T, via: 'mcp' };
        throw err;
      }
      try {
        const value = await viaRest();
        this.record(op, 'rest', (err as Error).message.slice(0, 160));
        return { value, via: 'rest' };
      } catch (restErr) {
        if (!done?.(restErr)) throw restErr;
        this.record(op, 'rest', 'already gone');
        return { value: undefined as T, via: 'rest' };
      }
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
      alreadyGone,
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
      alreadyGone,
    );
  }

  /**
   * Which of `wanted` aren't on the official schedule. A create returns nothing, not even an id,
   * and a new entry can take a moment to show up, so this reads a few times before calling one missing.
   */
  async missingPersonalTime(wanted: PersonalTimeInput[], tries = 3, waitMs = 1500): Promise<PersonalTimeInput[]> {
    let missing = wanted;
    for (let n = 0; n < tries && missing.length; n++) {
      if (n) await this.sleep(waitMs);
      const have = [...(await this.getSchedule()).value.personalTime];
      missing = wanted.filter((w) => {
        const k = have.findIndex((p) => samePersonalTime(p, w));
        if (k < 0) return true;
        have.splice(k, 1); // two blocks that read the same need two entries
        return false;
      });
    }
    return missing;
  }

  status() {
    return { ...this.mcp.status(), counts: { ...this.counts }, recent: this.log.slice(-10).reverse() };
  }
}

/** A removal that finds nothing to remove (404) is already done. */
const alreadyGone = (err: unknown) => err instanceof EventsApiError && err.kind === 'notFound';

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
