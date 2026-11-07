/**
 * build-demo-fixture: writes fixtures/demo/catalog.json and fixtures/demo/personas.json.
 *
 *   npx tsx scripts/build-demo-fixture.ts                      # --bootstrap (default): invented catalog
 *   npx tsx scripts/build-demo-fixture.ts --from .cache/reinvent2026.catalog.json
 *                                                              # anonymize a real snapshot (never committed)
 *
 * Options:
 *   --bootstrap                 Generate a fully invented, re:Invent-shaped catalog (default).
 *   --from <snapshot.json>      Anonymize a real snapshot: a Session[] or { items: Session[] } pages.
 *   --seed <n>                  PRNG seed (default 2026). Same seed + same input = identical output.
 *   --out <dir>                 Output directory (default fixtures/demo).
 *   --snapshot-date <date>      YYYY-MM-DD recorded in meta (default: the snapshot file's mtime date).
 *   --generated-at <date>       YYYY-MM-DD recorded in meta (default: today, local time).
 *   --guard <snapshot.json>     Bootstrap only: also prove the invented catalog is clear of this snapshot.
 *   --dry-run                   Build and check, print stats, write nothing.
 *
 * The real reinvent2026 catalog is registration-gated: snapshots stay in gitignored .cache/ or
 * data/catalog/. In --from mode the leak guardrail must pass or nothing is written.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { anonymizeSessions } from './demo-fixture/anonymize';
import { generateBootstrapSessions } from './demo-fixture/bootstrap';
import { buildCatalogDocument, DEFAULT_SEED, parseSnapshot, summarize, toJson, validateSessions } from './demo-fixture/catalog';
import { assertNoLeak, LeakError, LeakIndex } from './demo-fixture/guardrail';
import { buildPersonas } from './demo-fixture/personas';
import type { CatalogDocument, FixtureMode, Persona, Session } from './demo-fixture/types';

export { assertNoLeak, findLeaks, LeakError, LeakIndex } from './demo-fixture/guardrail';
export { anonymizeSessions } from './demo-fixture/anonymize';
export { generateBootstrapSessions } from './demo-fixture/bootstrap';
export { buildCatalogDocument, parseSnapshot, summarize, validateSessions } from './demo-fixture/catalog';
export { buildPersonas } from './demo-fixture/personas';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

export type BuildOptions = {
  mode: FixtureMode;
  seed: number;
  generatedAt: string;
  snapshotDate?: string | null;
  /** Real sessions to anonymize (anonymized mode). */
  source?: readonly Session[];
  /** Real sessions the bootstrap output must also be clear of (optional). */
  guard?: readonly Session[];
};

export type BuildResult = { catalog: CatalogDocument; personas: Persona[] };

/** Build the fixture in memory. Throws LeakError if any real content leaks, or Error on invalid structure. */
export function buildFixture(opts: BuildOptions): BuildResult {
  let sessions: Session[];
  if (opts.mode === 'anonymized') {
    const source = opts.source ?? [];
    if (source.length === 0) throw new Error('Anonymized mode needs a non-empty source snapshot.');
    sessions = anonymizeSessions(source, { seed: opts.seed });
    assertNoLeak(source, sessions);
  } else {
    const guard = opts.guard ?? [];
    sessions = generateBootstrapSessions({ seed: opts.seed, leakIndex: guard.length ? new LeakIndex(guard) : undefined });
    if (guard.length) assertNoLeak(guard, sessions);
  }
  const catalog = buildCatalogDocument({
    mode: opts.mode,
    seed: opts.seed,
    snapshotDate: opts.snapshotDate ?? null,
    generatedAt: opts.generatedAt,
    sessions,
  });
  const problems = validateSessions(catalog.sessions, { checkDayWindows: opts.mode === 'bootstrap' });
  if (problems.length) throw new Error(`Fixture failed validation:\n  - ${problems.slice(0, 20).join('\n  - ')}`);
  return { catalog, personas: buildPersonas(catalog.sessions) };
}

const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

function readSnapshot(path: string): Session[] {
  const sessions = parseSnapshot(readFileSync(path, 'utf8'));
  if (sessions.length === 0) throw new Error(`No sessions found in ${path}`);
  return sessions;
}

function printSummary(result: BuildResult, files: Array<[string, number]>): void {
  const s = summarize(result.catalog.sessions);
  const table = (label: string, rec: Record<string, number>) =>
    `${label}:\n${Object.entries(rec)
      .map(([k, v]) => `  ${k.padEnd(28)} ${v}`)
      .join('\n')}`;
  console.log(
    [
      `mode ${result.catalog.meta.mode}, seed ${result.catalog.meta.seed}, ${s.total} sessions (${s.allDay} all-day), ` +
        `${s.repeatGroups} repeat groups covering ${s.repeatInstances} instances, ${s.restricted} restricted`,
      table('By day', s.byDay),
      table('By venue', s.byVenue),
      table('By type', s.byType),
      table('By level (excluding all-day)', s.byLevel),
      table('By seat availability', s.bySeat),
      'Personas:',
      ...result.personas.map((p) => `  ${p.id.padEnd(20)} ${p.name.padEnd(16)} ${p.hotelId.padEnd(10)} anchors: ${p.anchors.join(', ')}`),
      ...files.map(([f, bytes]) => `${f}: ${(bytes / 1024).toFixed(1)} KiB`),
    ].join('\n'),
  );
}

export function main(argv = process.argv.slice(2)): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      bootstrap: { type: 'boolean', default: false },
      from: { type: 'string' },
      seed: { type: 'string' },
      out: { type: 'string' },
      'snapshot-date': { type: 'string' },
      'generated-at': { type: 'string' },
      guard: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  if (values.help) {
    const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    console.log(/\/\*\*([\s\S]*?)\*\//.exec(src)?.[1]?.replace(/^ \* ?/gm, '') ?? '');
    return 0;
  }
  if (values.bootstrap && values.from) throw new Error('Use either --bootstrap or --from, not both.');

  const seed = values.seed === undefined ? DEFAULT_SEED : Number(values.seed);
  if (!Number.isInteger(seed)) throw new Error(`--seed must be an integer, got ${values.seed}`);
  const dateFlag = (name: string, v: string | undefined) => {
    if (v !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`--${name} must be YYYY-MM-DD`);
    return v;
  };
  const generatedAt = dateFlag('generated-at', values['generated-at']) ?? localDate();
  const outDir = resolve(values.out ?? join(REPO_ROOT, 'fixtures', 'demo'));

  let opts: BuildOptions;
  if (values.from) {
    const requested = resolve(values.from);
    const from = existsSync(requested) ? realpathSync(requested) : requested;
    const fixturesDir = join(REPO_ROOT, 'fixtures');
    const fixturesReal = existsSync(fixturesDir) ? realpathSync(fixturesDir) : fixturesDir;
    if (isInside(requested, fixturesDir) || isInside(from, fixturesReal)) {
      throw new Error(`Refusing to read a real snapshot from ${relative(REPO_ROOT, from)}: fixtures/ is committed. Keep snapshots in .cache/ or data/catalog/.`);
    }
    opts = {
      mode: 'anonymized',
      seed,
      generatedAt,
      snapshotDate: dateFlag('snapshot-date', values['snapshot-date']) ?? localDate(statSync(from).mtime),
      source: readSnapshot(from),
    };
    console.log(`Anonymizing ${opts.source?.length} sessions from ${relative(REPO_ROOT, from) || from}`);
  } else {
    const guard = (values.guard ?? []).flatMap((g) => readSnapshot(resolve(g)));
    opts = { mode: 'bootstrap', seed, generatedAt, snapshotDate: dateFlag('snapshot-date', values['snapshot-date']) ?? null, guard };
    if (guard.length) console.log(`Bootstrap output will be checked against ${guard.length} snapshot sessions`);
  }

  let result: BuildResult;
  try {
    result = buildFixture(opts);
  } catch (err) {
    if (err instanceof LeakError) {
      console.error(`${err.message}\nRefusing to write the fixture.`);
      return 1;
    }
    throw err;
  }

  const catalogJson = toJson(result.catalog);
  const personasJson = toJson(result.personas);
  const catalogPath = join(outDir, 'catalog.json');
  const personasPath = join(outDir, 'personas.json');
  const catalogBytes = Buffer.byteLength(catalogJson);
  if (catalogBytes > MAX_CATALOG_BYTES) console.warn(`Warning: catalog.json is ${(catalogBytes / 1048576).toFixed(2)} MiB (target < 2 MiB)`);

  if (!values['dry-run']) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(catalogPath, catalogJson);
    writeFileSync(personasPath, personasJson);
  }
  printSummary(result, [
    [relative(REPO_ROOT, catalogPath), catalogBytes],
    [relative(REPO_ROOT, personasPath), Buffer.byteLength(personasJson)],
  ]);
  if (values['dry-run']) console.log('(dry run: nothing written)');
  return 0;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
