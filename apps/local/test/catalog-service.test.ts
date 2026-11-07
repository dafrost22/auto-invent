import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventsClient, Session } from '@auto-invent/core';
import { CatalogService } from '../src/catalog-service';
import { Hub } from '../src/hub';
import { Store } from '../src/store';

const s = (id: string): Session => ({ sessionId: id, abbreviation: id, title: `Session ${id}`, type: 'Breakout session' }) as Session;

describe('CatalogService refresh', () => {
  it('keeps added and removed sessions listed across back-to-back refreshes', async () => {
    let sessions = [s('A'), s('B')];
    const client = { getEvent: async () => ({ eventId: 'reinvent2026' }), listAllSessions: async () => sessions } as unknown as EventsClient;
    const events: string[][] = [];
    const hub = new Hub();
    hub.on((e) => {
      if (e.type === 'new-sessions') events.push(e.sessionIds);
    });
    const svc = new CatalogService('real', new Store(await mkdtemp(join(tmpdir(), 'ai-cat-'))), client, hub);

    expect((await svc.refresh()).newSessionIds).toEqual([]);
    sessions = [s('A'), s('C')];
    const second = await svc.refresh();
    expect(second.newSessionIds).toEqual(['C']);
    expect(second.removed?.map((r) => r.code)).toEqual(['B']);
    // A refresh moments later used to wipe the list.
    const third = await svc.refresh();
    expect(third.newSessionIds).toEqual(['C']);
    expect(third.removed?.map((r) => r.code)).toEqual(['B']);
    // The UI is told once, when the session first appears.
    expect(events).toEqual([['C']]);
  });

  it('keeps the cached catalog when a refresh comes back empty', async () => {
    let sessions = Array.from({ length: 20 }, (_, i) => s(`S${i}`));
    const client = { getEvent: async () => ({ eventId: 'reinvent2026' }), listAllSessions: async () => sessions } as unknown as EventsClient;
    const svc = new CatalogService('real', new Store(await mkdtemp(join(tmpdir(), 'ai-cat-'))), client, new Hub());
    await svc.refresh();
    sessions = [];
    await expect(svc.refresh()).rejects.toThrow(/keeping the cached copy/);
    const kept = await svc.get();
    expect(kept.sessions).toHaveLength(20);
    expect(kept.removed ?? []).toEqual([]);
  });
});
