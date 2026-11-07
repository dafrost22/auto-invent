import './env';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { serve } from '@hono/node-server';
import { EventsClient } from '@auto-invent/core';
import { Auth } from './auth';
import { CatalogService } from './catalog-service';
import { ALLOWED_PORTS, type Mode } from './config';
import { loadWorld } from './data';
import { EventsMcp } from './events-mcp';
import { ScheduleGateway } from './schedule-gateway';
import { Hub } from './hub';
import { Llm } from './llm';
import { AttendeeMemory } from './agent/memory';
import { Concierge } from './agent/concierge';
import { runMcpServer } from './mcp-server';
import { SeatWatcher } from './seat-watcher';
import { createApp } from './server';
import { Store } from './store';

const args = process.argv.slice(2);
const cmd = args.find((a) => !a.startsWith('-')) ?? 'start';
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function freePort(preferred?: number): Promise<number> {
  const candidates = preferred ? [preferred] : ALLOWED_PORTS;
  for (const p of candidates) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = createNetServer()
        .once('error', () => resolve(false))
        .once('listening', () => s.close(() => resolve(true)))
        .listen(p, '127.0.0.1');
    });
    if (ok) return p;
  }
  throw new Error(`None of the sign-in ports (${candidates.join(', ')}) are free. Close whatever is using them and try again.`);
}

function openBrowser(url: string) {
  const bin = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const argv = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(bin, argv, { stdio: 'ignore', detached: true }).unref();
}

async function main() {
  if (cmd === 'mcp') {
    await runMcpServer(flag('demo') ? 'demo' : 'real');
    return;
  }
  if (cmd === 'cloud-login') {
    console.log('cloud-login stores your sign-in in your own AWS account for the optional cloud stack.');
    console.log('Deploy the stack first (npm run deploy); this command is enabled once the stack exists.');
    process.exit(1);
  }

  const mode: Mode = cmd === 'demo' ? 'demo' : 'real';
  const requested = opt('port') ? Number(opt('port')) : undefined;
  if (requested && !ALLOWED_PORTS.includes(requested)) {
    console.warn(`Port ${requested} isn't one of the registered sign-in ports (8484–8489); Builder ID sign-in won't work on it.`);
  }
  const port = requested ?? (await freePort());
  const store = new Store();
  const auth = new Auth(store, port);
  await auth.load();
  const client = new EventsClient({ getAccessToken: () => auth.getAccessToken(), onUnauthorized: () => auth.refresh() });
  const hub = new Hub();
  const catalog = new CatalogService(mode, store, client, hub);
  const llm = new Llm();
  const world = await loadWorld();
  const watcher = new SeatWatcher(mode, client, hub);
  const mcp = new EventsMcp(() => auth.getAccessToken());
  const gateway = new ScheduleGateway(mcp, client);

  await llm.init();
  const saved = await store.read<{ watched?: string[] }>(mode === 'demo' ? 'demo-state.json' : 'state.json');
  if (saved?.watched) watcher.setWatched(saved.watched);
  watcher.start();

  const memory = new AttendeeMemory(mode);
  const concierge = new Concierge({ mode, llm, memory, store, catalog, world, auth });
  const app = createApp({ mode, port, store, auth, client, catalog, llm, hub, watcher, mcp, gateway, world, memory, concierge });
  serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });

  const url = `http://localhost:${port}`;
  console.log(`\n  auto:Invent ${mode === 'demo' ? '(demo mode: dummy data, no sign-in)' : ''}`);
  console.log(`  ${url}\n`);
  console.log(`  AI planning: ${llm.available ? `on (${llm.model}, Strands Agents SDK)` : `off — ${llm.reason}`}`);
  console.log(`  Memory: ${memory.baseDir}`);
  if (mode === 'real') console.log(`  Signed in: ${auth.status().signedIn ? auth.status().email ?? 'yes' : 'no (sign in from the app)'}`);
  console.log('');
  if (!flag('no-open') && !flag('dev')) openBrowser(url);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
