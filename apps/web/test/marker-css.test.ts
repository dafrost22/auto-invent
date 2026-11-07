import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// MapLibre places a marker by rewriting its element's inline `transform` every frame. So the
// element it gets must be a bare shell (`.map-marker`): a `transform` transition on it eases
// every move (the marker trails the map when you pan or zoom), and a `scale` on it scales the
// translate too (the marker jumps toward the bottom right on hover). The styled button inside
// the shell is free to grow.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const mapView = readFileSync(new URL('../src/components/MapView.tsx', import.meta.url), 'utf8');

const shellRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }))
  // Rules that style the shell itself, not something inside it.
  .filter((r) => r.selector.split(',').some((s) => /\.map-marker(?![\w-])[^\s>+~]*$/.test(s.trim())));

describe('map markers', () => {
  it('hands MapLibre a bare shell for every marker', () => {
    const elements = [...mapView.matchAll(/new maplibregl\.Marker\(\{\s*element:\s*([^,}]+)/g)].map((m) => m[1]!.trim());
    expect(elements.length).toBeGreaterThan(0);
    for (const e of elements) expect(e).toMatch(/^markerShell\(/);
  });

  it('never moves, scales or animates the shell', () => {
    expect(shellRules.length).toBeGreaterThan(0);
    for (const r of shellRules) {
      expect(r.body, r.selector).not.toMatch(/(^|[;\s])(transform|scale|translate|rotate)\s*:/);
      expect(r.body, r.selector).not.toMatch(/transition/);
    }
  });
});
