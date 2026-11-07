/** Server-sent events to the open UI: seat openings, new sessions, sync progress. */
export type HubEvent =
  | { type: 'seat-open'; sessionId: string; seat: string; at: number }
  | { type: 'new-sessions'; sessionIds: string[]; at: number }
  | { type: 'catalog'; count: number; fetchedAt: number }
  | { type: 'sync'; stage: string; done: number; total: number };

type Listener = (e: HubEvent) => void;

export class Hub {
  private listeners = new Set<Listener>();
  private recent: HubEvent[] = [];

  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  emit(e: HubEvent): void {
    this.recent = [...this.recent.slice(-49), e];
    for (const l of this.listeners) l(e);
  }

  backlog(): HubEvent[] {
    return this.recent;
  }
}
