import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppDeps } from '../src/server';
import { Store } from '../src/store';

describe('agent routes', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auto-invent-agent-'));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('clears the conversation without touching memory', async () => {
    const calls: string[] = [];
    const concierge = { available: true, reset: async () => void calls.push('reset') };
    const memory = { forgetAll: async () => void calls.push('forgetAll') };
    const a = createApp({ mode: 'real', port: 8485, store: new Store(dir), concierge, memory } as unknown as AppDeps);
    const res = await a.request('http://localhost:8485/api/agent/reset', { method: 'POST', headers: { host: 'localhost:8485', 'x-auto-invent': '1' } });
    expect(res.status).toBe(200);
    expect(calls).toEqual(['reset']);
  });
});
