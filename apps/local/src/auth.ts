import { createHash, randomBytes } from 'node:crypto';
import { OAUTH } from './config';
import type { Store } from './store';

type Tokens = {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
  email?: string;
};

type Pending = { verifier: string; returnTo: string; created: number };

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * AWS Builder ID sign-in for the Events API: OAuth 2.0 authorization code + PKCE, with the
 * loopback redirect this app listens on. Tokens never leave this process except to
 * oauth.awsevents.com and api.awsevents.com, and are never logged.
 */
export class Auth {
  private pending = new Map<string, Pending>();
  private tokens: Tokens | null = null;
  private refreshing: Promise<string | undefined> | null = null;
  readonly redirectUri: string;
  readonly logoutUri: string;

  constructor(
    private readonly store: Store,
    port: number,
  ) {
    this.redirectUri = `http://localhost:${port}/callback`;
    this.logoutUri = `http://localhost:${port}/logout`;
  }

  async load(): Promise<void> {
    this.tokens = await this.store.read<Tokens>('tokens.json');
  }

  status(): { signedIn: boolean; email?: string } {
    return this.tokens ? { signedIn: true, ...(this.tokens.email ? { email: this.tokens.email } : {}) } : { signedIn: false };
  }

  /** Step 1: a fresh verifier and state for every attempt, then the authorize URL. */
  beginLogin(returnTo = '/'): string {
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash('sha256').update(verifier).digest());
    const state = b64url(randomBytes(24));
    this.pending.set(state, { verifier, returnTo, created: Date.now() });
    for (const [k, v] of this.pending) if (Date.now() - v.created > 15 * 60_000) this.pending.delete(k);
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: OAUTH.clientId,
      redirect_uri: this.redirectUri,
      scope: OAUTH.scope,
      identity_provider: OAUTH.identityProvider,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    return `${OAUTH.authorize}?${q.toString()}`;
  }

  /** Step 2: check state, exchange the code with the same redirect_uri string. */
  async handleCallback(code: string, state: string): Promise<string> {
    const p = this.pending.get(state);
    if (!p) throw new Error('Sign-in expired or was started elsewhere. Please try again.');
    this.pending.delete(state);
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: OAUTH.clientId,
      redirect_uri: this.redirectUri,
      code,
      code_verifier: p.verifier,
    });
    await this.saveTokenResponse(await this.tokenRequest(body));
    return p.returnTo;
  }

  /** Current access token, refreshed a minute before expiry. */
  async getAccessToken(): Promise<string | undefined> {
    if (!this.tokens) return undefined;
    if (Date.now() < this.tokens.expiresAt - 60_000) return this.tokens.accessToken;
    return this.refresh();
  }

  /** Refresh once. A failure means the attendee needs to sign in again, not a retry loop. */
  refresh(): Promise<string | undefined> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const rt = this.tokens?.refreshToken;
        if (!rt) return undefined;
        const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: OAUTH.clientId, refresh_token: rt });
        const json = await this.tokenRequest(body);
        await this.saveTokenResponse({ ...json, refresh_token: json.refresh_token ?? rt });
        return this.tokens?.accessToken;
      } catch (err) {
        // Only a definite rejection (an expired or revoked refresh token, e.g. `invalid_grant`)
        // means signing in again. A network blip or a 5xx keeps the tokens for the next try,
        // so a dead casino Wi-Fi spot doesn't sign the attendee out.
        if (err instanceof TokenRejected) await this.clear();
        return undefined;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /** Signs out of this app: revokes the refresh token and deletes both tokens. */
  async logout(): Promise<{ builderIdLogoutUrl: string }> {
    const rt = this.tokens?.refreshToken;
    if (rt) {
      await fetch(OAUTH.revoke, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: OAUTH.clientId, token: rt }),
      }).catch(() => undefined);
    }
    await this.clear();
    // Optional second step: end the Builder ID browser session too (both endpoints are required).
    const inner = `${OAUTH.logout}?client_id=${OAUTH.clientId}&logout_uri=${encodeURIComponent(this.logoutUri)}`;
    return { builderIdLogoutUrl: `${OAUTH.builderIdLogout}?redirect_uri=${encodeURIComponent(inner)}` };
  }

  /** Hands the refresh token to the attendee's own layer 2 stack (cloud-login). */
  refreshTokenForCloudHandoff(): string | undefined {
    return this.tokens?.refreshToken;
  }

  private async clear() {
    this.tokens = null;
    await this.store.remove('tokens.json');
  }

  private async tokenRequest(body: URLSearchParams): Promise<TokenResponse> {
    const res = await fetch(OAUTH.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      const message = `Sign-in failed (${err.error ?? res.status}).`;
      throw res.status === 400 || res.status === 401 ? new TokenRejected(message) : new Error(message);
    }
    return (await res.json()) as TokenResponse;
  }

  private async saveTokenResponse(json: TokenResponse) {
    this.tokens = {
      accessToken: json.access_token,
      ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
      ...(json.id_token ? { idToken: json.id_token } : {}),
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      ...(emailFrom(json.id_token) ? { email: emailFrom(json.id_token)! } : {}),
    };
    await this.store.write('tokens.json', this.tokens);
  }
}

/** The token endpoint refused the grant (400/401): the stored sign-in is no longer usable. */
class TokenRejected extends Error {}

type TokenResponse = { access_token: string; refresh_token?: string; id_token?: string; expires_in?: number };

/** Reads the email claim from the ID token for display only (not used for any trust decision). */
function emailFrom(idToken?: string): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: string };
    return payload.email;
  } catch {
    return undefined;
  }
}
