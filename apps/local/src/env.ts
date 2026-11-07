import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Loads local settings before anything reads process.env. Imported first by main.ts.
 *
 * Two files are read, both optional: `.env` in the auto:Invent home (`~/.auto-invent/.env`,
 * outside the repo, so a key there can never be committed), then `.env` at the repo root
 * (gitignored), which wins over the first. Variables already set in the shell win over both.
 */
const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const home = process.env.AUTO_INVENT_HOME ?? join(homedir(), '.auto-invent');
const files = [join(home, '.env'), join(repoRoot, '.env')].filter((f) => existsSync(f));
if (files.length) {
  const shell = { ...process.env };
  for (const f of files) process.loadEnvFile(f);
  for (const [k, v] of Object.entries(shell)) process.env[k] = v;
}
