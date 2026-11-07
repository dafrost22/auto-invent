/**
 * Deterministic seeded randomness. Everything in the fixture pipeline draws from here,
 * so the same seed always produces byte-identical output.
 */

export type Weighted<T> = ReadonlyArray<readonly [T, number]>;

/** mulberry32: small, fast, good enough for fixture generation. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit hash, used to derive independent sub-streams from labels. */
export function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export type Rng = {
  readonly seed: number;
  /** Float in [0, 1). */
  next(): number;
  /** Integer in [min, max], inclusive. */
  int(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  weighted<T>(items: Weighted<T>): T;
  /** k distinct items, uniformly. */
  sample<T>(items: readonly T[], k: number): T[];
  /** k distinct items, drawn without replacement by weight. */
  weightedSample<T>(items: Weighted<T>, k: number): T[];
  shuffle<T>(items: readonly T[]): T[];
  /** An independent stream derived from this one's seed and a label. */
  fork(label: string): Rng;
};

export function createRng(seed: number): Rng {
  const next = mulberry32(seed);
  const rng: Rng = {
    seed,
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    chance(p) {
      return next() < p;
    },
    pick(items) {
      if (items.length === 0) throw new Error('rng.pick on an empty list');
      return items[Math.floor(next() * items.length)] as (typeof items)[number];
    },
    weighted(items) {
      let total = 0;
      for (const [, w] of items) total += Math.max(0, w);
      if (items.length === 0 || total <= 0) throw new Error('rng.weighted on an empty or zero-weight list');
      let r = next() * total;
      for (const [value, w] of items) {
        r -= Math.max(0, w);
        if (r < 0) return value;
      }
      return (items[items.length - 1] as readonly [unknown, number])[0] as never;
    },
    sample(items, k) {
      return rng.shuffle(items).slice(0, Math.max(0, Math.min(k, items.length)));
    },
    weightedSample(items, k) {
      const pool = items.filter(([, w]) => w > 0).map(([v, w]) => [v, w] as const);
      const out: Array<(typeof pool)[number][0]> = [];
      while (out.length < k && pool.length > 0) {
        const value = rng.weighted(pool);
        out.push(value);
        pool.splice(
          pool.findIndex(([v]) => v === value),
          1,
        );
      }
      return out;
    },
    shuffle(items) {
      const out = items.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j] as (typeof out)[number], out[i] as (typeof out)[number]];
      }
      return out;
    },
    fork(label) {
      return createRng(hashString(`${seed}:${label}`));
    },
  };
  return rng;
}
