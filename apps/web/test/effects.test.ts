import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// React calls whatever an effect returns as its cleanup. An arrow without braces returns its
// expression, and browser APIs change: Chrome's scrollIntoView now returns a Promise, which
// crashed the app the moment a chat message arrived. Effects always use a block body.
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });

describe('effects', () => {
  it('never return a value by accident', () => {
    const src = join(__dirname, '../src');
    const offenders = files(src).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .map((line, n) => ({ line, n }))
        .filter(({ line }) => /use(Layout)?Effect\(\s*\(\)\s*=>\s*[^{\s]/.test(line))
        .map(({ n }) => `${f.slice(src.length + 1)}:${n + 1}`),
    );
    expect(offenders).toEqual([]);
  });
});
