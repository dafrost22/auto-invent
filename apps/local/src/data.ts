import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildWorld,
  type CampusCollection,
  type Event,
  type FormatInfo,
  type Logistics,
  type PathsData,
  type Session,
  type TransitCollection,
  type World,
} from '@auto-invent/core';
import { DATA_DIR, FIXTURE_DIR } from './config';

async function json<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function optionalJson<T>(path: string): Promise<T | undefined> {
  try {
    return await json<T>(path);
  } catch {
    return undefined;
  }
}

export async function loadWorld(logisticsOverride?: Partial<Logistics>): Promise<World> {
  const [campus, monorail, logistics, formats, paths] = await Promise.all([
    json<CampusCollection>(join(DATA_DIR, 'campus.geo.json')),
    optionalJson<TransitCollection>(join(DATA_DIR, 'transit/monorail.geo.json')),
    json<Logistics>(join(DATA_DIR, 'logistics-2026.json')),
    json<FormatInfo[]>(join(DATA_DIR, 'formats.json')),
    optionalJson<PathsData>(join(DATA_DIR, 'paths.json')),
  ]);
  return buildWorld({
    campus,
    ...(monorail ? { monorail } : {}),
    ...(paths ? { paths } : {}),
    logistics: { ...logistics, ...logisticsOverride },
    formats,
  });
}

export type DemoFixture = { meta: Record<string, unknown>; event: Event; sessions: Session[] };

export async function loadDemoFixture(): Promise<DemoFixture> {
  return json<DemoFixture>(join(FIXTURE_DIR, 'catalog.json'));
}

export async function loadDemoPersonas(): Promise<unknown[]> {
  return (await optionalJson<unknown[]>(join(FIXTURE_DIR, 'personas.json'))) ?? [];
}
