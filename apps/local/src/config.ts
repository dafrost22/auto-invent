import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Mode = 'real' | 'demo';

/** Reserved loopback ports the Builder ID client accepts (8484–8489). 8484 is left for Claude Code's MCP sign-in. */
export const ALLOWED_PORTS = [8485, 8486, 8487, 8488, 8489, 8484];

export const OAUTH = {
  authorize: 'https://oauth.awsevents.com/oauth2/authorize',
  token: 'https://oauth.awsevents.com/oauth2/token',
  revoke: 'https://oauth.awsevents.com/oauth2/revoke',
  logout: 'https://oauth.awsevents.com/logout',
  builderIdLogout: 'https://idp.awsevents.com/oidc/logout',
  clientId: '7vmom55m1qstvq8i71ph127bfq',
  scope: 'openid email events/access',
  identityProvider: 'AWSBuilderID',
} as const;

export const EVENTS_MCP_URL = 'https://api.awsevents.com/mcp';

const here = fileURLToPath(new URL('.', import.meta.url));
export const REPO_ROOT = resolve(here, '../../..');
export const WEB_DIST = join(REPO_ROOT, 'apps/web/dist');
export const DATA_DIR = join(REPO_ROOT, 'data');
export const FIXTURE_DIR = join(REPO_ROOT, 'fixtures/demo');

/** Per-user state lives outside the repo. Override with AUTO_INVENT_HOME. */
export const HOME = process.env.AUTO_INVENT_HOME ?? join(homedir(), '.auto-invent');

export const EVENT_ID = process.env.AUTO_INVENT_EVENT_ID ?? 'reinvent2026';
