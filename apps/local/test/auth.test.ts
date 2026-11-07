import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../src/auth';
import { Store } from '../src/store';

describe('sign-in refresh', () => {
  let dir: string;
  let store: Store;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'auto-invent-auth-'));
    store = new Store(dir);
    // An access token that has already expired, so the next call refreshes.
    await store.write('tokens.json', { accessToken: 'old', refreshToken: 'rt', expiresAt: Date.now() - 1000 });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });

  async function refreshWith(response: () => Promise<Response>) {
    vi.stubGlobal('fetch', vi.fn(response));
    const auth = new Auth(store, 8485);
    await auth.load();
    return { token: await auth.getAccessToken(), auth };
  }

  it('signs out when the refresh token is rejected', async () => {
    const { token, auth } = await refreshWith(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    expect(token).toBeUndefined();
    expect(auth.status().signedIn).toBe(false);
    expect(await store.read('tokens.json')).toBeNull();
  });

  it('keeps the sign-in through a network failure or a server error', async () => {
    for (const response of [
      async () => Promise.reject(new TypeError('fetch failed')),
      async () => new Response('busy', { status: 503 }),
    ]) {
      const { token, auth } = await refreshWith(response);
      expect(token).toBeUndefined();
      expect(auth.status().signedIn).toBe(true);
      expect(await store.read('tokens.json')).not.toBeNull();
    }
  });

  it('stores a rotated refresh token', async () => {
    const { token } = await refreshWith(async () => new Response(JSON.stringify({ access_token: 'new', refresh_token: 'rt2', expires_in: 3600 })));
    expect(token).toBe('new');
    expect((await store.read<{ refreshToken: string }>('tokens.json'))?.refreshToken).toBe('rt2');
  });
});
