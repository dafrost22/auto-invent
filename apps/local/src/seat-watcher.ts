import type { EventsClient, SeatAvailability } from '@auto-invent/core';
import { EVENT_ID } from './config';
import type { Hub } from './hub';

// 'veryLimited' still has seats left: a band moving into any of these means you can reserve.
const OPEN: Array<SeatAvailability | null> = ['available', 'limited', 'veryLimited'];

/**
 * Watches seat availability on Plan B and wish-listed sessions and notifies when a seat opens.
 * It only ever notifies: reserving is always the attendee's own confirmed action, never automatic.
 * Polls well inside the GetSession quota (120/min): at most 20 sessions per minute.
 */
export class SeatWatcher {
  private watched = new Set<string>();
  private last = new Map<string, SeatAvailability | null>();
  private timer: NodeJS.Timeout | null = null;
  private cursor = 0;

  constructor(
    private readonly mode: 'real' | 'demo',
    private readonly client: EventsClient,
    private readonly hub: Hub,
    private readonly perTick = 20,
    private readonly intervalMs = 60_000,
  ) {}

  setWatched(ids: string[]): void {
    this.watched = new Set(ids.slice(0, 200));
    for (const id of [...this.last.keys()]) if (!this.watched.has(id)) this.last.delete(id);
  }

  list(): string[] {
    return [...this.watched];
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.mode === 'demo' ? 45_000 : this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    const ids = [...this.watched];
    if (ids.length === 0) return;
    if (this.mode === 'demo') {
      // Demo mode has no live seats: occasionally simulate one opening so the feature is visible.
      const id = ids[Math.floor(Math.random() * ids.length)]!;
      if (Math.random() < 0.5) this.hub.emit({ type: 'seat-open', sessionId: id, seat: 'limited', at: Date.now() });
      return;
    }
    const batch: string[] = [];
    for (let i = 0; i < Math.min(this.perTick, ids.length); i++) batch.push(ids[(this.cursor + i) % ids.length]!);
    this.cursor = (this.cursor + batch.length) % Math.max(ids.length, 1);
    for (const id of batch) {
      const s = await this.client.getSession(EVENT_ID, id);
      const now = s.seatAvailability ?? null;
      const before = this.last.get(id);
      this.last.set(id, now);
      if (before !== undefined && !OPEN.includes(before) && OPEN.includes(now)) {
        this.hub.emit({ type: 'seat-open', sessionId: id, seat: now ?? 'available', at: Date.now() });
      }
    }
  }
}
