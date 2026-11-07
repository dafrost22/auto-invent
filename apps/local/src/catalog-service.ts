import type { Event, EventsClient, Session } from '@auto-invent/core';
import { EVENT_ID } from './config';
import { loadDemoFixture } from './data';
import type { Hub } from './hub';
import type { Store } from './store';

export type CatalogSnapshot = {
  event: Event;
  sessions: Session[];
  fetchedAt: number;
  source: 'api' | 'cache' | 'fixture';
  locale: string;
  /** Sessions added in the last two days (re:Invent adds sessions during the week). */
  newSessionIds: string[];
  /** When each of those first appeared, so a refresh moments later doesn't erase them. */
  newSeenAt?: Record<string, number>;
  /** Sessions that left the catalog in the last two days: plans and favorites may still point at them. */
  removed?: RemovedSession[];
};

export type RemovedSession = { sessionId: string; code: string; title: string; at: number };

const TTL_MS = 6 * 60 * 60 * 1000;
/** A refresh returning less than this share of the cached sessions is treated as a bad read. */
const MIN_KEEP_FRACTION = 0.9;
/** How long an added or removed session stays listed across refreshes. */
const CHANGE_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * The API has no search: we walk the whole catalog, cache it per attendee on this machine
 * (never in the repo), and refresh at low frequency to respect quotas.
 */
export class CatalogService {
  private current: CatalogSnapshot | null = null;
  private inflight: Promise<CatalogSnapshot> | null = null;

  constructor(
    private readonly mode: 'real' | 'demo',
    private readonly store: Store,
    private readonly client: EventsClient,
    private readonly hub: Hub,
  ) {}

  private file(locale: string) {
    return `cache/${EVENT_ID}/catalog.${locale}.json`;
  }

  /** What we have right now, without waiting on a refresh (stale copies refresh in the background). */
  async peek(locale = 'en-US'): Promise<CatalogSnapshot | null> {
    if (this.mode === 'demo') return this.get();
    if (!this.current) this.current = await this.store.read<CatalogSnapshot>(this.file(locale));
    if (this.current && Date.now() - this.current.fetchedAt >= TTL_MS) void this.refresh(locale).catch(() => undefined);
    return this.current;
  }

  async get(opts: { force?: boolean; locale?: string } = {}): Promise<CatalogSnapshot> {
    const locale = opts.locale ?? 'en-US';
    if (this.mode === 'demo') {
      if (!this.current) {
        const f = await loadDemoFixture();
        this.current = { event: f.event, sessions: f.sessions, fetchedAt: Date.now(), source: 'fixture', locale, newSessionIds: [] };
      }
      return this.current;
    }
    if (!opts.force && this.current && this.current.locale === locale && Date.now() - this.current.fetchedAt < TTL_MS) return this.current;
    if (!opts.force && !this.current) {
      const cached = await this.store.read<CatalogSnapshot>(this.file(locale));
      if (cached) {
        this.current = { ...cached, source: 'cache' };
        if (Date.now() - cached.fetchedAt >= TTL_MS) void this.refresh(locale).catch(() => undefined);
        return this.current;
      }
    }
    return this.refresh(locale);
  }

  refresh(locale = 'en-US'): Promise<CatalogSnapshot> {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const previous = this.current ?? (await this.store.read<CatalogSnapshot>(this.file(locale)));
        const [event, sessions] = await Promise.all([
          this.client.getEvent(EVENT_ID),
          this.client.listAllSessions(EVENT_ID, { locale }),
        ]);
        // Under load (reserved-seating opening day) the API has returned an empty list. A refresh
        // that loses most of the catalog is a bad read, not real removals: keep what we have.
        if (previous && previous.sessions.length > 0 && sessions.length < previous.sessions.length * MIN_KEEP_FRACTION) {
          throw new Error(`Catalog refresh returned ${sessions.length} of ${previous.sessions.length} sessions; keeping the cached copy`);
        }
        const now = Date.now();
        const recent = (at: number) => now - at < CHANGE_WINDOW_MS;
        const before = new Set(previous?.sessions.map((s) => s.sessionId) ?? []);
        const live = new Set(sessions.map((s) => s.sessionId));
        const fresh = previous ? sessions.filter((s) => !before.has(s.sessionId)).map((s) => s.sessionId) : [];
        const newSeenAt: Record<string, number> = {};
        for (const [id, at] of Object.entries(previous?.newSeenAt ?? {})) if (live.has(id) && recent(at)) newSeenAt[id] = at;
        for (const id of fresh) newSeenAt[id] ??= now;
        const removed: RemovedSession[] = [
          ...(previous?.removed ?? []).filter((r) => recent(r.at) && !live.has(r.sessionId)),
          ...(previous?.sessions ?? [])
            .filter((s) => !live.has(s.sessionId))
            .map((s) => ({ sessionId: s.sessionId, code: s.abbreviation ?? s.sessionId, title: s.title, at: now })),
        ];
        const snap: CatalogSnapshot = { event, sessions, fetchedAt: now, source: 'api', locale, newSessionIds: Object.keys(newSeenAt), newSeenAt, removed };
        await this.store.write(this.file(locale), snap);
        this.current = snap;
        this.hub.emit({ type: 'catalog', count: sessions.length, fetchedAt: snap.fetchedAt });
        if (fresh.length) this.hub.emit({ type: 'new-sessions', sessionIds: fresh, at: now });
        return snap;
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }
}
