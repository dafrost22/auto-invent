import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/store';

describe('Store', () => {
  it('survives many concurrent writes without corrupting the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ai-store-'));
    const store = new Store(dir);
    await Promise.all(Array.from({ length: 40 }, (_, i) => store.write('state.json', { i, pad: 'x'.repeat(i * 50) })));
    const parsed = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    expect(parsed.i).toBe(39);
    expect((await stat(join(dir, 'state.json'))).mode & 0o777).toBe(0o600);
  });

  it('merges concurrent updates without losing any', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ai-store-'));
    const store = new Store(dir);
    await Promise.all(Array.from({ length: 25 }, (_, i) => store.update<Record<string, number>>('s.json', (p) => ({ ...(p ?? {}), [`k${i}`]: i }))));
    expect(Object.keys((await store.read<Record<string, number>>('s.json'))!).length).toBe(25);
  });
});
