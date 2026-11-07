import type { NormSession } from './catalog';
import type { Profile } from './profile';

export type Tier = 'must' | 'want' | 'nice' | 'skip';

export type Scored = {
  id: string;
  /** 0–1 relevance to this attendee. */
  score: number;
  tier: Tier;
  /** Planner objective weight derived from score, tier and format. */
  value: number;
  /** Short, human reasons ("Covers AWS Lambda and Amazon EventBridge"). */
  reasons: string[];
};

/** Optional LLM rerank output, keyed by session id. */
export type LlmHints = Record<string, { score: number; why: string }>;

export type ScoreOptions = {
  pinned?: Set<string>;
  banned?: Set<string>;
  llm?: LlmHints;
};

const lc = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));

function overlap(sessionVals: string[], wanted: Set<string>): { frac: number; hits: string[] } {
  if (sessionVals.length === 0 || wanted.size === 0) return { frac: 0, hits: [] };
  const hits = sessionVals.filter((v) => wanted.has(v.toLowerCase()));
  // Mostly "how much of this session is about what you want", plus a little for breadth of overlap.
  const frac = 0.75 * (hits.length / Math.min(sessionVals.length, 3)) + 0.25 * (Math.min(hits.length, 3) / 3);
  return { frac, hits };
}

const TOKEN = /[a-z0-9][a-z0-9+#.-]{2,}/g;
const STOP = new Set(['the', 'and', 'with', 'for', 'your', 'how', 'from', 'into', 'using', 'build', 'building', 'aws', 'amazon']);
function tokens(s: string): Set<string> {
  return new Set((s.toLowerCase().match(TOKEN) ?? []).filter((t) => !STOP.has(t)));
}

export function scoreSession(s: NormSession, profile: Profile, opts: ScoreOptions = {}): Scored {
  const reasons: string[] = [];
  if (opts.banned?.has(s.id)) return { id: s.id, score: 0, tier: 'skip', value: 0, reasons: ['You removed this'] };

  const services = overlap(s.tags.services, lc(profile.services));
  const topics = overlap(s.tags.topics, lc(profile.topics));
  const areas = overlap(s.tags.areasOfInterest, lc(profile.areasOfInterest));
  const roles = overlap(s.tags.roles, lc(profile.roles));
  const industries = overlap(s.tags.industries, lc(profile.industries));

  // Free-text goals against title and abstract.
  const goalTokens = tokens(profile.goals.join(' '));
  const textTokens = tokens(`${s.title} ${s.abstract}`);
  let goalHits = 0;
  for (const t of goalTokens) if (textTokens.has(t)) goalHits++;
  const goals = goalTokens.size ? Math.min(1, goalHits / 3) : 0;

  // Deepen = what you already use; broaden = the areas you care about, new services welcome.
  const deepen = 0.55 * Math.min(1, services.frac) + 0.2 * Math.min(1, topics.frac) + 0.25 * Math.min(1, areas.frac);
  const novelServices = s.tags.services.length > 0 && services.hits.length === 0;
  const broaden =
    0.45 * Math.min(1, areas.frac) + 0.35 * Math.min(1, topics.frac) + (novelServices && (areas.frac || topics.frac) ? 0.2 : 0);
  let score = (1 - profile.explore) * deepen + profile.explore * broaden;
  score = 0.72 * score + 0.1 * Math.min(1, roles.frac) + 0.05 * Math.min(1, industries.frac) + 0.13 * goals;

  // Level fit.
  if (s.level !== null && profile.levels.length) {
    const d = Math.min(...profile.levels.map((l) => Math.abs(l - s.level!)));
    const fit = d === 0 ? 1 : d === 100 ? 0.75 : 0.45;
    score *= fit;
    if (d === 0) reasons.push(`${s.level}-level, right at your level`);
  }

  // Format preferences and in-person value (unrecorded formats are worth being there for).
  const f = s.format;
  if (f) {
    score *= f.handsOn ? 0.8 + 0.4 * profile.handsOn : 1.1 - 0.3 * profile.handsOn;
    score *= 0.75 + 0.25 * f.inPersonValue;
    if (!f.recorded && score > 0.2) reasons.push(`${s.type}s aren't recorded, so it's worth attending live`);
    if (f.handsOn && profile.handsOn >= 0.6) reasons.push('Hands-on');
  }

  if (services.hits.length) reasons.unshift(`Covers ${listOf(services.hits)}`);
  else if (areas.hits.length) reasons.unshift(`${listOf(areas.hits)}`);
  else if (topics.hits.length) reasons.unshift(`${listOf(topics.hits)}`);
  if (novelServices && profile.explore >= 0.5 && (areas.frac || topics.frac)) reasons.push('Something new for you');

  // Hard-ish negatives.
  const excl = lc(profile.excludes);
  const excluded =
    excl.size > 0 &&
    [...s.tags.services, ...s.tags.topics, ...s.tags.areasOfInterest].some((v) => excl.has(v.toLowerCase()));
  if (excluded) {
    score *= 0.1;
    reasons.push('Matches something you want to avoid');
  }
  if (s.restricted) {
    score *= 0.3;
    reasons.push(`Part of ${s.experiences.join(', ')} (attendance may be restricted)`);
  }
  if (s.reservable && s.seat === 'unavailable') {
    score *= 0.65;
    reasons.push('Full: walk-up line only');
  }

  const hint = opts.llm?.[s.id];
  if (hint) {
    score = 0.4 * score + 0.6 * hint.score;
    if (hint.why) reasons.unshift(hint.why);
  }

  score = Math.max(0, Math.min(1, score));
  let tier: Tier = score >= 0.55 ? 'must' : score >= 0.32 ? 'want' : score >= 0.14 ? 'nice' : 'skip';
  if (opts.pinned?.has(s.id)) tier = 'must';
  const tierWeight = { must: 10, want: 5, nice: 2, skip: 0 }[tier];
  return { id: s.id, score, tier, value: tierWeight * (0.5 + score), reasons: dedupe(reasons).slice(0, 3) };
}

export function scoreCatalog(sessions: NormSession[], profile: Profile, opts: ScoreOptions = {}): Map<string, Scored> {
  return new Map(sessions.map((s) => [s.id, scoreSession(s, profile, opts)]));
}

function listOf(xs: string[]): string {
  const u = [...new Set(xs)];
  return u.length <= 2 ? u.join(' and ') : `${u.slice(0, 2).join(', ')} and more`;
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}
