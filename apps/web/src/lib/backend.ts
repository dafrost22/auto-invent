import type { BulkResult, Event, LlmHints, Profile, Proposal, Schedule, Session, WeekPlan } from '@auto-invent/core';

export type Mode = 'real' | 'demo' | 'static-demo';

export type Status = {
  mode: Mode;
  eventId: string;
  auth: { signedIn: boolean; email?: string };
  llm: { available: boolean; model: string | null; reason: string };
  agent?: { available: boolean; harness: string };
  catalog: { count: number; fetchedAt: number; source: string; unmappedVenues: string[] } | null;
};

export type CatalogPayload = { event: Event; sessions: Session[]; fetchedAt: number; newSessionIds: string[]; demo: boolean };

export type Persona = {
  id: string;
  name: string;
  headline: string;
  resumeText: string;
  hotelId: string;
  days: string[];
  anchors: string[];
  profile: Profile;
};

export type SyncResult = {
  simulated: boolean;
  /** `staleFavorites`: favorites auto:Invent added whose sessions have left the plan. A sync never removes them. */
  plan: { favoritesToAdd: string[]; staleFavorites: string[]; personalTimeToCreate: unknown[]; personalTimeToDelete: string[]; unchanged: number };
  failures: Array<{ op: string; id: string; code: string; message?: string }>;
  /** Blocks the schedule accepted that couldn't be seen on it when read back. */
  unconfirmed?: string[];
};

export type RemovedFavorites = { simulated: boolean; removed: string[]; failures: Array<{ id: string; code: string; message?: string }> };

/** `confirmed` is false when the entry was accepted but couldn't be seen on the schedule when read back. */
export type AddedCommitment = { simulated: boolean; via: string; confirmed?: boolean };

export type ServerEvent =
  | { type: 'seat-open'; sessionId: string; seat: string; at: number }
  | { type: 'new-sessions'; sessionIds: string[]; at: number }
  | { type: 'catalog'; count: number; fetchedAt: number }
  | { type: 'sync'; stage: string; done: number; total: number };

export type Approval = { id: string; tool: string; summary: string };

/**
 * A commitment as it's written to the official schedule: the venue or room goes into the entry's
 * location. `option` is one held beside the pick for that time, written marked as an option.
 */
export type OfficialCommitment = { title: string; start: number; end: number; placeId: string; room?: string; option?: boolean };

/** What a sync writes. `personalTime: false` is a favorites-only sync that leaves personal time alone; `favorites: false` leaves favorites alone. */
export type SyncChoice = { includeTravel: boolean; includeCommitments: boolean; includeMeals: boolean; includeBackups?: boolean; personalTime?: boolean; favorites?: boolean };

/**
 * Proof that the attendee confirmed a reservation change, or a favorite's removal, in its dialog.
 * Reserving or cancelling a seat, or taking a session off their favorites, is never one stray
 * click: the type makes every caller pass it, and the local app refuses the request without it.
 */
export type Confirmed = { confirmed: true };

export type AgentReply = { reply: string; proposals: Proposal[]; tools: string[]; approvals: Approval[]; reservations: string[] };
export type McpStatus = {
  demo: boolean;
  connected: boolean;
  tools: string[];
  counts: { mcp: number; rest: number };
  recent: Array<{ at: number; op: string; via: 'mcp' | 'rest'; note?: string }>;
  lastError: string | null;
};
export type MemoryItem = { key: string; topic: string; facts: string[] };

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The web app talks to the local app (layer 1) or, in the public demo, to nothing at all. */
export interface Backend {
  mode: Mode;
  status(): Promise<Status>;
  catalog(opts?: { force?: boolean; locale?: string }): Promise<CatalogPayload>;
  personas(): Promise<Persona[]>;
  schedule(): Promise<Schedule | null>;
  loadState(): Promise<Record<string, unknown>>;
  saveState(s: Record<string, unknown>): Promise<void>;
  extractProfile(text: string): Promise<Profile | null>;
  rerank(profile: Profile, candidates: Array<{ id: string; title: string; abstract: string; type: string; level: string }>): Promise<LlmHints | null>;
  parseInvite(text: string, today: string): Promise<{ title: string; start: number; end: number; location: string; placeId?: string | null } | null>;
  ask(message: string, at: { now: number; here?: string; day?: string }): Promise<AgentReply>;
  approve(decisions: Record<string, boolean>): Promise<AgentReply>;
  /** Makes the concierge forget the conversation (not what it remembers about the attendee). */
  clearChat(): Promise<void>;
  addCommitment(c: OfficialCommitment): Promise<AddedCommitment>;
  /** Takes a commitment auto:Invent wrote back off the official schedule. */
  removeCommitment(c: OfficialCommitment): Promise<{ simulated: boolean; via: string; removed: number }>;
  mcpStatus(): Promise<McpStatus>;
  memory(): Promise<{ items: MemoryItem[]; dir: string | null }>;
  remember(topic: string, fact: string): Promise<void>;
  forget(key: string | null): Promise<void>;
  sync(week: WeekPlan, options: SyncChoice): Promise<SyncResult>;
  /** Takes favorites auto:Invent added off the official schedule. Only the review dialog may call it (see Confirmed): a sync never removes one. */
  removeFavorites(sessionIds: string[], confirm: Confirmed): Promise<RemovedFavorites>;
  /** Changes a reservation. Only the confirmation dialog may call these (see Confirmed). */
  reserve(sessionId: string, confirm: Confirmed): Promise<{ simulated: boolean; result: BulkResult }>;
  cancel(sessionId: string, confirm: Confirmed): Promise<void>;
  watch(sessionIds: string[]): Promise<void>;
  footprint(): Promise<Array<{ service: string; usd: number }>>;
  logout(): Promise<{ builderIdLogoutUrl: string } | null>;
  subscribe(cb: (e: ServerEvent) => void): () => void;
}

const H = { 'content-type': 'application/json', 'x-auto-invent': '1' };

async function http<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: H, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string; reason?: string };
  if (!res.ok) throw new ApiError(json.error ?? String(res.status), json.message ?? json.reason ?? res.statusText);
  return json;
}

class HttpBackend implements Backend {
  constructor(readonly mode: Mode) {}
  status = () => http<Status>('GET', '/api/status');
  catalog = (o: { force?: boolean; locale?: string } = {}) =>
    http<CatalogPayload>('GET', `/api/catalog?${new URLSearchParams({ ...(o.force ? { force: '1' } : {}), ...(o.locale ? { locale: o.locale } : {}) })}`);
  personas = () => http<Persona[]>('GET', '/api/personas');
  schedule = () => http<Schedule>('GET', '/api/schedule').catch(() => null);
  loadState = () => http<Record<string, unknown>>('GET', '/api/state');
  saveState = async (s: Record<string, unknown>) => void (await http('PUT', '/api/state', s));
  extractProfile = async (text: string) => (await http<{ profile: Profile }>('POST', '/api/profile/extract', { text }).catch(() => null))?.profile ?? null;
  rerank = async (profile: Profile, candidates: Parameters<Backend['rerank']>[1]) =>
    (await http<{ hints: LlmHints | null }>('POST', '/api/rerank', { profile, candidates }).catch(() => null))?.hints ?? null;
  parseInvite = async (text: string, today: string) =>
    (await http<{ event: Awaited<ReturnType<Backend['parseInvite']>> }>('POST', '/api/invite/parse', { text, today }).catch(() => null))?.event ?? null;
  ask = (message: string, at: { now: number; here?: string; day?: string }) => http<AgentReply>('POST', '/api/agent', { message, ...at });
  approve = (decisions: Record<string, boolean>) => http<AgentReply>('POST', '/api/agent/approve', { decisions });
  clearChat = async () => void (await http('POST', '/api/agent/reset'));
  addCommitment = (c: OfficialCommitment) => http<AddedCommitment>('POST', '/api/schedule/commitment', c);
  removeCommitment = (c: OfficialCommitment) =>
    http<{ simulated: boolean; via: string; removed: number }>('POST', '/api/schedule/commitment/remove', c);
  mcpStatus = () => http<McpStatus>('GET', '/api/mcp/status');
  memory = () => http<{ items: MemoryItem[]; dir: string | null }>('GET', '/api/memory');
  remember = async (topic: string, fact: string) => void (await http('POST', '/api/memory', { topic, fact }).catch(() => undefined));
  forget = async (key: string | null) => void (await http('DELETE', key ? `/api/memory/${encodeURIComponent(key)}` : '/api/memory'));
  sync = (week: WeekPlan, options: Parameters<Backend['sync']>[1]) => http<SyncResult>('POST', '/api/sync', { week, options });
  removeFavorites = (sessionIds: string[], confirm: Confirmed) => http<RemovedFavorites>('POST', '/api/favorites/remove', { sessionIds, ...confirm });
  reserve = (sessionId: string, confirm: Confirmed) => http<{ simulated: boolean; result: BulkResult }>('POST', '/api/reserve', { sessionId, ...confirm });
  cancel = async (sessionId: string, confirm: Confirmed) => void (await http('POST', '/api/cancel', { sessionId, ...confirm }));
  watch = async (sessionIds: string[]) => void (await http('POST', '/api/watch', { sessionIds }));
  footprint = async () => (await http<{ services: Array<{ service: string; usd: number }> }>('POST', '/api/footprint', {})).services;
  logout = () => http<{ builderIdLogoutUrl: string }>('POST', '/api/auth/logout', {});
  subscribe(cb: (e: ServerEvent) => void) {
    const es = new EventSource('/api/events');
    es.onmessage = (m) => {
      try {
        cb(JSON.parse(m.data) as ServerEvent);
      } catch {
        /* ignore */
      }
    };
    return () => es.close();
  }
}

/**
 * Layer 3: the public demo is a static site. Dummy data, planning in the browser, state in
 * localStorage, and write-back simulated. It never touches the real catalog.
 */
class StaticDemoBackend implements Backend {
  readonly mode: Mode = 'static-demo';
  private key = 'auto-invent:demo-state';
  private listeners = new Set<(e: ServerEvent) => void>();
  private watched: string[] = [];
  private timer: number | null = null;

  async status(): Promise<Status> {
    return {
      mode: 'static-demo',
      eventId: 'reinvent2026-demo',
      auth: { signedIn: false },
      llm: { available: false, model: null, reason: 'The public demo uses pre-computed profiles; clone and run locally for AI planning.' },
      catalog: null,
    };
  }
  async catalog(): Promise<CatalogPayload> {
    const f = (await import('../../../../fixtures/demo/catalog.json')).default as unknown as { event: Event; sessions: Session[] };
    return { event: f.event, sessions: f.sessions, fetchedAt: Date.now(), newSessionIds: [], demo: true };
  }
  async personas(): Promise<Persona[]> {
    return (await import('../../../../fixtures/demo/personas.json')).default as unknown as Persona[];
  }
  async schedule(): Promise<Schedule> {
    return ((await this.loadState()).demoSchedule as Schedule | undefined) ?? { reserved: [], favorites: [], personalTime: [] };
  }
  async loadState(): Promise<Record<string, unknown>> {
    try {
      return JSON.parse(localStorage.getItem(this.key) ?? '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  async saveState(s: Record<string, unknown>): Promise<void> {
    try {
      localStorage.setItem(this.key, JSON.stringify({ ...(await this.loadState()), ...s }));
    } catch {
      /* private mode: state just won't persist */
    }
  }
  extractProfile = async () => null;
  rerank = async () => null;
  parseInvite = async () => null;
  async ask(): Promise<AgentReply> {
    throw new ApiError('llm-unavailable', 'The public demo has no AI agent. Clone and run locally with Bedrock access.');
  }
  async approve(): Promise<AgentReply> {
    throw new ApiError('llm-unavailable', 'The public demo has no AI agent.');
  }
  async clearChat() {}
  async addCommitment() {
    return { simulated: true, via: 'demo' };
  }
  async removeCommitment() {
    return { simulated: true, via: 'demo', removed: 0 };
  }
  async mcpStatus(): Promise<McpStatus> {
    return { demo: true, connected: false, tools: [], counts: { mcp: 0, rest: 0 }, recent: [], lastError: null };
  }
  /** Demo memory lives in this browser only. */
  async memory() {
    const st = await this.loadState();
    const items = ((st.memory as MemoryItem[] | undefined) ?? []).slice();
    return { items, dir: null };
  }
  async remember(topic: string, fact: string) {
    const st = await this.loadState();
    const items = ((st.memory as MemoryItem[] | undefined) ?? []).slice();
    const key = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const hit = items.find((m) => m.key === key);
    if (hit) hit.facts = [...hit.facts, fact].slice(-20);
    else items.push({ key, topic, facts: [fact] });
    await this.saveState({ memory: items });
  }
  async forget(key: string | null) {
    const st = await this.loadState();
    const items = ((st.memory as MemoryItem[] | undefined) ?? []).filter((m) => key !== null && m.key !== key);
    await this.saveState({ memory: items });
  }
  async sync(): Promise<SyncResult> {
    return { simulated: true, plan: { favoritesToAdd: [], staleFavorites: [], personalTimeToCreate: [], personalTimeToDelete: [], unchanged: 0 }, failures: [] };
  }
  async removeFavorites(sessionIds: string[], _confirm: Confirmed): Promise<RemovedFavorites> {
    const st = await this.loadState();
    const sch = (st.demoSchedule as Schedule | undefined) ?? { reserved: [], favorites: [], personalTime: [] };
    await this.saveState({ demoSchedule: { ...sch, favorites: sch.favorites.filter((x) => !sessionIds.includes(x)) } });
    return { simulated: true, removed: sessionIds, failures: [] };
  }
  async reserve(sessionId: string, _confirm: Confirmed) {
    const st = await this.loadState();
    const sch = (st.demoSchedule as Schedule | undefined) ?? { reserved: [], favorites: [], personalTime: [] };
    await this.saveState({ demoSchedule: { ...sch, reserved: [...new Set([...sch.reserved, sessionId])] } });
    return { simulated: true, result: { successful: [sessionId], failed: [] } };
  }
  async cancel(sessionId: string, _confirm: Confirmed) {
    const st = await this.loadState();
    const sch = (st.demoSchedule as Schedule | undefined) ?? { reserved: [], favorites: [], personalTime: [] };
    await this.saveState({ demoSchedule: { ...sch, reserved: sch.reserved.filter((x) => x !== sessionId) } });
  }
  async watch(ids: string[]) {
    this.watched = ids;
    if (this.timer === null && typeof window !== 'undefined') {
      this.timer = window.setInterval(() => {
        const id = this.watched[Math.floor(Math.random() * this.watched.length)];
        if (id && Math.random() < 0.5) for (const l of this.listeners) l({ type: 'seat-open', sessionId: id, seat: 'limited', at: Date.now() });
      }, 45_000);
    }
  }
  async footprint(): Promise<Array<{ service: string; usd: number }>> {
    throw new ApiError('demo', 'Reading your AWS usage needs the local app and your own AWS credentials.');
  }
  logout = async () => null;
  subscribe(cb: (e: ServerEvent) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export async function detectBackend(): Promise<Backend> {
  if (import.meta.env.MODE === 'static-demo') return new StaticDemoBackend();
  try {
    const res = await fetch('/api/status');
    if (res.ok) {
      const s = (await res.json()) as Status;
      return new HttpBackend(s.mode);
    }
  } catch {
    /* no local server */
  }
  return new StaticDemoBackend();
}
