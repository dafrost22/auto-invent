import {
  PlanContext,
  defaultPlanRequest,
  emptyProfile,
  normalizeCatalog,
  planWeek,
  scoreCatalog,
  type Catalog,
  type LlmHints,
  type PlanRequest,
  type Profile,
  type WeekPlan,
  type World,
} from '@auto-invent/core';
import type { CatalogService } from './catalog-service';
import type { Store } from './store';

/** What the web app persists: enough to rebuild a planning context outside the browser. */
/** The web app saves Claude's rerank as `hints`; `llmHints` is the older name, still read. */
export type SavedPlanning = { profile?: Profile; request?: PlanRequest; week?: WeekPlan; hints?: LlmHints | null; llmHints?: LlmHints };

export async function planningContext(
  mode: 'real' | 'demo',
  store: Store,
  catalogService: CatalogService,
  world: World,
): Promise<{ ctx: PlanContext; catalog: Catalog; week: WeekPlan; saved: SavedPlanning }> {
  const saved = (await store.read<SavedPlanning>(mode === 'demo' ? 'demo-state.json' : 'state.json')) ?? {};
  const snap = await catalogService.get();
  const catalog = normalizeCatalog(snap.sessions, world);
  const profile = saved.profile ?? emptyProfile();
  const request = saved.request ?? defaultPlanRequest({ days: catalog.days.filter((d) => d >= '2026-11-30'), hotelId: 'venetian' });
  const scores = scoreCatalog(catalog.sessions, profile, {
    pinned: new Set(request.anchors),
    banned: new Set(request.banned),
    ...((saved.hints ?? saved.llmHints) ? { llm: (saved.hints ?? saved.llmHints)! } : {}),
  });
  const ctx = new PlanContext(world, catalog, scores, request);
  return { ctx, catalog, week: saved.week ?? planWeek(ctx), saved };
}
