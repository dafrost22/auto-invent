import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppDeps } from '../src/server';
import { Store } from '../src/store';

// Reserving or cancelling a seat must never happen by accident: the local app refuses any
// request that doesn't carry the confirmation the app's dialog sends.
describe('reservation routes', () => {
  let dir: string;
  let calls: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auto-invent-reserve-'));
    calls = [];
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  function app(mode: 'real' | 'demo') {
    const client = {
      reserveSessions: async (_e: string, ids: string[]) => {
        calls.push(`reserve ${ids.join(',')}`);
        return { successful: ids, failed: [] };
      },
      cancelReservation: async (_e: string, id: string) => void calls.push(`cancel ${id}`),
    };
    return createApp({ mode, port: 8485, store: new Store(dir), client } as unknown as AppDeps);
  }
  const post = (a: ReturnType<typeof app>, path: string, body: unknown) =>
    a.request(`http://localhost:8485${path}`, {
      method: 'POST',
      headers: { host: 'localhost:8485', 'x-auto-invent': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  for (const path of ['/api/reserve', '/api/cancel']) {
    it(`${path} refuses a request without confirmation`, async () => {
      const a = app('real');
      for (const body of [{ sessionId: 'S1' }, { sessionId: 'S1', confirmed: 'yes' }, { sessionId: 'S1', confirmed: 1 }, { confirmed: true }]) {
        const res = await post(a, path, body);
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe('confirmationRequired');
      }
      expect(calls).toEqual([]);
    });
  }

  it('reserves and cancels once confirmed', async () => {
    const a = app('real');
    expect((await post(a, '/api/reserve', { sessionId: 'S1', confirmed: true })).status).toBe(200);
    expect((await post(a, '/api/cancel', { sessionId: 'S1', confirmed: true })).status).toBe(200);
    expect(calls).toEqual(['reserve S1', 'cancel S1']);
  });

  it('demo mode needs the same confirmation', async () => {
    const a = app('demo');
    expect((await post(a, '/api/reserve', { sessionId: 'S1' })).status).toBe(400);
    expect((await post(a, '/api/reserve', { sessionId: 'S1', confirmed: true })).status).toBe(200);
    expect(((await new Store(dir).read<{ demoSchedule: { reserved: string[] } }>('demo-state.json'))?.demoSchedule.reserved)).toEqual(['S1']);
    expect(calls).toEqual([]);
  });
});
