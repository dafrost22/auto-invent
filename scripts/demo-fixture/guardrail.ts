/**
 * Leak guardrail: proves that nothing identifying from a real catalog snapshot made it into
 * the demo fixture. It checks titles, abstract sentences, speaker names and session codes,
 * both exact and near-duplicate (token-set Jaccard on normalized text).
 */
import type { Session } from './types';

export const NEAR_DUPLICATE_THRESHOLD = 0.8;
/** Abstract sentences shorter than this are ignored (too generic to identify a session). */
export const MIN_SENTENCE_CHARS = 25;
/** Real titles are also searched for inside output text, but only when they are this long in tokens. */
const MIN_TITLE_TOKENS_FOR_SUBSTRING = 4;
/** Code-like tokens (letters and digits) at least this long are searched for anywhere in the output. */
const MIN_CODE_TOKEN_CHARS = 5;

export type LeakKind = 'title' | 'sentence' | 'speaker' | 'code';

export type Leak = {
  kind: LeakKind;
  /** How it matched. */
  match: 'exact' | 'near-duplicate' | 'contains';
  /** The output session the leak was found in. */
  sessionId: string;
  /** The offending output text. */
  output: string;
  /** The real source text it matched. */
  source: string;
  similarity?: number;
};

export class LeakError extends Error {
  readonly leaks: Leak[];
  constructor(leaks: Leak[]) {
    const shown = leaks
      .slice(0, 20)
      .map(
        (l) =>
          `  - [${l.kind}/${l.match}${l.similarity !== undefined ? ` ${l.similarity.toFixed(2)}` : ''}] ${l.sessionId}: "${truncate(l.output)}" ~ source "${truncate(l.source)}"`,
      )
      .join('\n');
    super(`Leak guardrail failed: ${leaks.length} real item(s) found in the output.\n${shown}${leaks.length > 20 ? '\n  ...' : ''}`);
    this.name = 'LeakError';
    this.leaks = leaks;
  }
}

const truncate = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ---------------------------------------------------------------------------
// Text normalization
// ---------------------------------------------------------------------------

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function tokens(text: string): string[] {
  const n = normalizeText(text);
  return n ? n.split(' ') : [];
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokens(text));
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (large.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Split an abstract into sentences on terminal punctuation followed by whitespace, or on line breaks. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])["'”’)\]]*\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Sentences long enough to be checked. */
export function checkableSentences(text: string | undefined): string[] {
  return text ? splitSentences(text).filter((s) => s.length >= MIN_SENTENCE_CHARS) : [];
}

/** The name part of a speaker entry ("Jane Doe, Principal Engineer, Example Corp" → "Jane Doe"). */
export function speakerNamePart(name: string): string {
  return (name.split(',')[0] ?? '').trim();
}

/** Uppercase a session code and strip the demo prefix and any repeat suffix: "DMO-SVL301-R1" → "SVL301". */
export function baseCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/^DMO-/, '')
    .replace(/-R\d*$/, '');
}

function codeTokens(code: string): string[] {
  return code
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length >= MIN_CODE_TOKEN_CHARS && /[A-Z]/.test(t) && /\d/.test(t));
}

// ---------------------------------------------------------------------------
// Near-duplicate index (token-set Jaccard with prefix filtering)
// ---------------------------------------------------------------------------

type Unit = { text: string; kind: 'title' | 'sentence'; tokens: Set<string> };

class JaccardIndex {
  private readonly units: Unit[] = [];
  private readonly postings = new Map<string, number[]>();
  private readonly exact = new Map<string, number>();

  add(text: string, kind: Unit['kind']): void {
    const toks = tokenSet(text);
    if (toks.size === 0) return;
    const norm = [...toks].sort().join(' ');
    if (this.exact.has(norm)) return;
    const id = this.units.length;
    this.units.push({ text, kind, tokens: toks });
    this.exact.set(norm, id);
    for (const t of toks) {
      const list = this.postings.get(t);
      if (list) list.push(id);
      else this.postings.set(t, [id]);
    }
  }

  /** Best source unit with Jaccard ≥ threshold, if any. */
  query(text: string, threshold: number): { unit: Unit; similarity: number } | undefined {
    const a = tokenSet(text);
    if (a.size === 0) return undefined;
    // Prefix filtering: if J(A,B) ≥ t then |A∩B| ≥ t|A|, so B must contain at least one of any
    // (|A| - ceil(t|A|) + 1) tokens of A. Use the rarest tokens (unknown ones first) as the prefix.
    const sorted = [...a].sort((x, y) => (this.postings.get(x)?.length ?? 0) - (this.postings.get(y)?.length ?? 0) || (x < y ? -1 : 1));
    const prefixLen = a.size - Math.ceil(threshold * a.size - 1e-9) + 1;
    const candidates = new Set<number>();
    for (const t of sorted.slice(0, prefixLen)) for (const id of this.postings.get(t) ?? []) candidates.add(id);
    let best: { unit: Unit; similarity: number } | undefined;
    for (const id of candidates) {
      const unit = this.units[id] as Unit;
      const b = unit.tokens.size;
      if (b < threshold * a.size - 1e-9 || b * threshold > a.size + 1e-9) continue;
      const sim = jaccard(a, unit.tokens);
      if (sim >= threshold - 1e-9 && (!best || sim > best.similarity)) best = { unit, similarity: sim };
    }
    return best;
  }
}

// ---------------------------------------------------------------------------
// Substring index: finds any "needle" (real text) inside a "haystack" (output text)
// ---------------------------------------------------------------------------

type Needle = { text: string; norm: string; kind: LeakKind };

class SubstringIndex {
  /** First-k-token shingle → needles starting with it (k = 2 or 3). */
  private readonly byShingle = new Map<string, Needle[]>();

  add(text: string, kind: LeakKind, minTokens: number): void {
    const toks = tokens(text);
    if (toks.length < Math.max(2, minTokens)) return;
    const key = toks.slice(0, Math.min(3, toks.length)).join(' ');
    const needle: Needle = { text, norm: toks.join(' '), kind };
    const list = this.byShingle.get(key);
    if (list) {
      if (!list.some((n) => n.norm === needle.norm)) list.push(needle);
    } else this.byShingle.set(key, [needle]);
  }

  find(haystack: string): Needle[] {
    const toks = tokens(haystack);
    if (toks.length < 2) return [];
    const padded = ` ${toks.join(' ')} `;
    const found = new Map<string, Needle>();
    for (let i = 0; i + 1 < toks.length; i++) {
      for (const k of [2, 3]) {
        if (i + k > toks.length) continue;
        const list = this.byShingle.get(toks.slice(i, i + k).join(' '));
        if (!list) continue;
        for (const n of list) if (!found.has(n.norm) && padded.includes(` ${n.norm} `)) found.set(n.norm, n);
      }
    }
    return [...found.values()];
  }
}

// ---------------------------------------------------------------------------
// Leak index over a real source catalog
// ---------------------------------------------------------------------------

/**
 * Everything identifying in a source catalog, indexed for fast checks. Used after generation
 * (`findLeaks`) and during generation, to reject a candidate title, sentence or name up front.
 */
export class LeakIndex {
  private readonly jaccardIndex = new JaccardIndex();
  private readonly substrings = new SubstringIndex();
  private readonly exactUnits = new Map<string, string>();
  private readonly speakerNames = new Map<string, string>();
  private readonly codes = new Map<string, string>();
  private readonly codeTokenSet = new Map<string, string>();
  readonly isEmpty: boolean;

  constructor(source: readonly Session[], readonly threshold = NEAR_DUPLICATE_THRESHOLD) {
    for (const s of source) {
      if (s.title) this.addUnit(s.title, 'title');
      for (const sentence of checkableSentences(s.abstract)) this.addUnit(sentence, 'sentence');
      for (const sp of s.speakers ?? []) {
        if (!sp.name) continue;
        const namePart = speakerNamePart(sp.name);
        for (const n of [namePart, sp.name]) {
          const norm = normalizeText(n);
          if (norm) this.speakerNames.set(norm, sp.name);
        }
        this.substrings.add(namePart, 'speaker', 2);
      }
      for (const code of [s.abbreviation, s.sessionId]) {
        if (!code) continue;
        this.codes.set(baseCode(code), code);
        this.codes.set(code.trim().toUpperCase(), code);
        for (const t of codeTokens(code)) this.codeTokenSet.set(t, code);
      }
    }
    this.isEmpty = this.exactUnits.size === 0 && this.speakerNames.size === 0 && this.codes.size === 0;
  }

  private addUnit(text: string, kind: 'title' | 'sentence'): void {
    const norm = normalizeText(text);
    if (!norm) return;
    this.exactUnits.set(norm, text);
    this.jaccardIndex.add(text, kind);
    this.substrings.add(text, kind, kind === 'title' ? MIN_TITLE_TOKENS_FOR_SUBSTRING : 3);
  }

  /** A title or abstract sentence: exact or near-duplicate of any real title or sentence. */
  checkUnit(text: string, kind: 'title' | 'sentence', sessionId = ''): Leak[] {
    const norm = normalizeText(text);
    if (!norm) return [];
    const exact = this.exactUnits.get(norm);
    if (exact !== undefined) return [{ kind, match: 'exact', sessionId, output: text, source: exact }];
    const near = this.jaccardIndex.query(text, this.threshold);
    if (near) return [{ kind, match: 'near-duplicate', sessionId, output: text, source: near.unit.text, similarity: near.similarity }];
    return [];
  }

  /** Free text (title, abstract, room, speaker line): contains a real title, sentence, speaker name or code. */
  checkText(text: string, sessionId = ''): Leak[] {
    const leaks: Leak[] = this.substrings
      .find(text)
      .map((n) => ({ kind: n.kind, match: 'contains' as const, sessionId, output: text, source: n.text }));
    for (const t of codeTokens(text)) {
      const src = this.codeTokenSet.get(t);
      if (src) leaks.push({ kind: 'code', match: 'contains', sessionId, output: text, source: src });
    }
    return leaks;
  }

  checkSpeaker(name: string, sessionId = ''): Leak[] {
    for (const candidate of [speakerNamePart(name), name]) {
      const src = this.speakerNames.get(normalizeText(candidate));
      if (src) return [{ kind: 'speaker', match: 'exact', sessionId, output: name, source: src }];
    }
    return [];
  }

  checkCode(code: string, sessionId = ''): Leak[] {
    const src = this.codes.get(baseCode(code)) ?? this.codes.get(code.trim().toUpperCase());
    return src ? [{ kind: 'code', match: 'exact', sessionId, output: code, source: src }] : [];
  }

  /** True when a candidate abstract is clean (every checkable sentence, and the text as a whole). */
  abstractIsClean(abstract: string): boolean {
    return checkableSentences(abstract).every((s) => this.checkUnit(s, 'sentence').length === 0) && this.checkText(abstract).length === 0;
  }

  titleIsClean(title: string): boolean {
    return this.checkUnit(title, 'title').length === 0 && this.checkText(title).length === 0;
  }

  checkSession(s: Session): Leak[] {
    const id = s.sessionId;
    const leaks: Leak[] = [];
    if (s.title) leaks.push(...this.checkUnit(s.title, 'title', id), ...this.checkText(s.title, id));
    if (s.abstract) {
      for (const sentence of checkableSentences(s.abstract)) leaks.push(...this.checkUnit(sentence, 'sentence', id));
      leaks.push(...this.checkText(s.abstract, id));
    }
    for (const sp of s.speakers ?? []) {
      if (!sp.name) continue;
      leaks.push(...this.checkSpeaker(sp.name, id), ...this.checkText(sp.name, id));
    }
    if (s.room) leaks.push(...this.checkText(s.room, id));
    for (const code of [s.sessionId, s.abbreviation]) {
      if (!code) continue;
      leaks.push(...this.checkCode(code, id), ...this.checkText(code, id));
    }
    return leaks;
  }
}

/** Every leak of `source` content into `output`, deduplicated. */
export function findLeaks(source: readonly Session[], output: readonly Session[], index = new LeakIndex(source)): Leak[] {
  const seen = new Set<string>();
  const leaks: Leak[] = [];
  for (const s of output) {
    for (const leak of index.checkSession(s)) {
      const key = `${leak.sessionId}|${leak.kind}|${leak.source}`;
      if (seen.has(key)) continue;
      seen.add(key);
      leaks.push(leak);
    }
  }
  return leaks;
}

/**
 * Throws a LeakError if any real title, abstract sentence (≥ 25 chars), speaker name, or session
 * code / abbreviation / sessionId from `source` appears in `output`, exactly or as a near-duplicate
 * (normalized token-set Jaccard ≥ 0.8 for titles and sentences).
 */
export function assertNoLeak(source: readonly Session[], output: readonly Session[]): void {
  const leaks = findLeaks(source, output);
  if (leaks.length > 0) throw new LeakError(leaks);
}
