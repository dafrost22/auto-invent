import type {
  BulkResult,
  Event,
  ListSessionsResponse,
  PersonalTimeInput,
  Schedule,
  Session,
} from './types';

export const EVENTS_API_BASE = 'https://api.awsevents.com';

/** Error kinds map 1:1 to the API's documented error responses. */
export type EventsErrorKind =
  | 'validation' // 400, not retriable
  | 'authentication' // 401, refresh once then retry
  | 'notRegistered' // 403, signing in again won't help
  | 'notFound' // 404
  | 'operationClosed' // 409, intentionally disabled (e.g. reservations before Oct 8)
  | 'throttled' // 429, honor Retry-After
  | 'service' // 500
  | 'unavailable' // 503, back off and retry
  | 'network';

export class EventsApiError extends Error {
  constructor(
    readonly kind: EventsErrorKind,
    readonly status: number,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'EventsApiError';
  }
}

const KIND_BY_STATUS: Record<number, EventsErrorKind> = {
  400: 'validation',
  401: 'authentication',
  403: 'notRegistered',
  404: 'notFound',
  409: 'operationClosed',
  429: 'throttled',
  500: 'service',
  503: 'unavailable',
};

/** The typed error for an API status, wherever it was reported (the MCP server puts a refusal in the result body). */
export function eventsApiError(status: number, message: string, retryAfterSec?: number): EventsApiError {
  return new EventsApiError(KIND_BY_STATUS[status] ?? 'service', status, message, retryAfterSec);
}

export type EventsClientOptions = {
  /** Returns the current access token, or undefined for anonymous calls. */
  getAccessToken?: () => Promise<string | undefined>;
  /** Called once on a 401; should refresh and return a new token (or undefined to give up). */
  onUnauthorized?: () => Promise<string | undefined>;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Max automatic retries for 429/503 (default 3). */
  maxRetries?: number;
  /** Sleep hook, injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Typed client for the AWS Events API. The only place in the codebase that talks to
 * api.awsevents.com. Access tokens are sent only to this origin, never logged.
 */
export class EventsClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(private readonly opts: EventsClientOptions = {}) {
    this.base = opts.baseUrl ?? EVENTS_API_BASE;
    this.f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleep = opts.sleep ?? defaultSleep;
    this.maxRetries = opts.maxRetries ?? 3;
  }

  // ---------------------------------------------------------------- catalog

  async listEvents(includePast = false): Promise<Event[]> {
    const r = await this.request<{ items: Event[] }>('GET', `/v1/events${includePast ? '?includePast=true' : ''}`);
    return r.items;
  }

  async getEvent(eventId: string): Promise<Event> {
    return (await this.request<{ event: Event }>('GET', `/v1/events/${enc(eventId)}`)).event;
  }

  async listSessionsPage(
    eventId: string,
    params: { nextToken?: string; locale?: string; includeAbstracts?: boolean } = {},
  ): Promise<ListSessionsResponse> {
    const q = new URLSearchParams();
    if (params.nextToken) q.set('nextToken', params.nextToken);
    if (params.locale) q.set('locale', params.locale);
    if (params.includeAbstracts === false) q.set('includeAbstracts', 'false');
    const qs = q.toString();
    return this.request<ListSessionsResponse>('GET', `/v1/events/${enc(eventId)}/sessions${qs ? `?${qs}` : ''}`);
  }

  /** Walks every page. The API has no search or filter: fetch all and filter locally. */
  async listAllSessions(
    eventId: string,
    params: { locale?: string; includeAbstracts?: boolean; onPage?: (loaded: number, total: number) => void } = {},
  ): Promise<Session[]> {
    const all: Session[] = [];
    let nextToken: string | undefined;
    do {
      const page = await this.listSessionsPage(eventId, { ...params, ...(nextToken ? { nextToken } : {}) });
      all.push(...page.items);
      params.onPage?.(all.length, page.totalCount);
      nextToken = page.nextToken;
    } while (nextToken);
    return all;
  }

  async getSession(eventId: string, sessionId: string, locale?: string): Promise<Session> {
    const qs = locale ? `?locale=${enc(locale)}` : '';
    return (
      await this.request<{ session: Session }>('GET', `/v1/events/${enc(eventId)}/sessions/${enc(sessionId)}${qs}`)
    ).session;
  }

  // --------------------------------------------------------------- schedule

  async getSchedule(eventId: string): Promise<Schedule> {
    return (await this.request<{ schedule: Schedule }>('GET', `/v1/events/${enc(eventId)}/schedule`)).schedule;
  }

  /** Per-session result: always inspect `failed`, even on success. */
  async reserveSessions(eventId: string, sessionIds: string[]): Promise<BulkResult> {
    return (
      await this.request<{ result: BulkResult }>('POST', `/v1/events/${enc(eventId)}/reservations`, { sessionIds })
    ).result;
  }

  async cancelReservation(eventId: string, sessionId: string): Promise<void> {
    await this.request('DELETE', `/v1/events/${enc(eventId)}/reservations/${enc(sessionId)}`);
  }

  async associateFavorites(eventId: string, sessionIds: string[]): Promise<BulkResult> {
    return (
      await this.request<{ result: BulkResult }>('POST', `/v1/events/${enc(eventId)}/favorites`, { sessionIds })
    ).result;
  }

  async disassociateFavorite(eventId: string, sessionId: string): Promise<void> {
    await this.request('DELETE', `/v1/events/${enc(eventId)}/favorites/${enc(sessionId)}`);
  }

  /** Returns 204 with no body: re-read the schedule to learn the new personalTimeId. */
  async createPersonalTime(eventId: string, input: PersonalTimeInput): Promise<void> {
    await this.request('POST', `/v1/events/${enc(eventId)}/personal-time`, input);
  }

  /** Full replacement: omitted optional fields are cleared. */
  async updatePersonalTime(eventId: string, personalTimeId: string, input: PersonalTimeInput): Promise<void> {
    await this.request('PUT', `/v1/events/${enc(eventId)}/personal-time/${enc(personalTimeId)}`, input);
  }

  /** Idempotent: deleting an entry that is already gone succeeds. */
  async deletePersonalTime(eventId: string, personalTimeId: string): Promise<void> {
    await this.request('DELETE', `/v1/events/${enc(eventId)}/personal-time/${enc(personalTimeId)}`);
  }

  // ---------------------------------------------------------------- plumbing

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    let token = await this.opts.getAccessToken?.();
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';

      let res: Response;
      try {
        res = await this.f(`${this.base}${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch (err) {
        throw new EventsApiError('network', 0, `Network error calling Events API: ${(err as Error).message}`);
      }

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }

      const kind = KIND_BY_STATUS[res.status] ?? 'service';
      const message = await readMessage(res);
      const retryAfter = Number(res.headers.get('retry-after') ?? '');

      // 401: refresh once, then retry. A second 401 means sign-in is needed.
      if (kind === 'authentication' && !refreshed && this.opts.onUnauthorized) {
        refreshed = true;
        token = await this.opts.onUnauthorized();
        if (token) continue;
      }
      if ((kind === 'throttled' || kind === 'unavailable') && attempt < this.maxRetries) {
        const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 2 ** attempt;
        await this.sleep(waitSec * 1000);
        continue;
      }
      throw new EventsApiError(kind, res.status, message, Number.isFinite(retryAfter) ? retryAfter : undefined);
    }
  }
}

const enc = encodeURIComponent;

async function readMessage(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { message?: string };
    return j.message ?? res.statusText;
  } catch {
    return res.statusText;
  }
}
