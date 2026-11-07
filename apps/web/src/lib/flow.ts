import type { Mode } from '@auto-invent/core';
import type { Map as MapLibreMap, StyleImageInterface } from 'maplibre-gl';

export type FlowMode = Exclude<Mode, 'stay'>;

/**
 * How each way of getting around moves along its path on the map. Sizes are CSS pixels: `height`
 * is the line's thickness, `period` the length of one repeat, `speed` how fast it travels toward
 * where you're going. Each mode is drawn by hand into a small pattern image:
 *
 *   walk        footsteps: staggered left and right dots, slow
 *   shuttle     rounded green dashes
 *   monorail    long blue cars with windows, fast
 *   cab         gold with a checker band, quick
 *   accessible  purple dashes
 */
export type FlowStyle = { color: string; height: number; period: number; speed: number };

export const FLOW: Record<FlowMode, FlowStyle> = {
  walk: { color: '#0b172a', height: 7, period: 14, speed: 9 },
  shuttle: { color: '#14805c', height: 5, period: 17, speed: 24 },
  monorail: { color: '#1f63e8', height: 6, period: 22, speed: 40 },
  cab: { color: '#b07a00', height: 5, period: 16, speed: 32 },
  accessible: { color: '#7b3fe4', height: 5, period: 15, speed: 18 },
};

const RATIO = 2; // draw at 2x for crisp lines on high-density screens

/** One repeat of a mode's pattern, starting `x` CSS pixels along. */
function draw(ctx: CanvasRenderingContext2D, m: FlowMode, x: number) {
  const s = FLOW[m];
  const h = s.height;
  ctx.fillStyle = s.color;
  const round = (x0: number, w: number, r: number, y0 = 0, hh = h) => {
    ctx.beginPath();
    ctx.roundRect(x0, y0, w, hh, r);
    ctx.fill();
  };
  switch (m) {
    case 'walk': {
      // Left foot, then the right a half stride later.
      for (const [dx, y] of [
        [0, h * 0.3],
        [s.period / 2, h * 0.7],
      ] as const) {
        ctx.beginPath();
        ctx.ellipse(x + dx + 2.2, y, 2.2, 1.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'monorail': {
      round(x, s.period - 3, 2);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      for (const wx of [3.5, 8.5, 13.5]) round(x + wx, 3, 0.8, h * 0.28, h * 0.36);
      break;
    }
    case 'cab': {
      round(x, s.period - 3, 1.5);
      ctx.fillStyle = '#1a1a1a';
      for (let i = 0; i < 4; i++) ctx.fillRect(x + 3 + i * 2, i % 2 ? h / 2 : 0.8, 2, h / 2 - 0.8);
      break;
    }
    case 'shuttle':
      round(x, s.period - 6, h / 2);
      break;
    case 'accessible':
      round(x, s.period - 5, h / 2);
      break;
  }
}

/**
 * The pattern image for a mode, redrawn every frame a little further along so it moves toward
 * the end of the line. Updating an image is cheap for MapLibre (no re-layout), unlike changing a
 * dasharray, which re-lays out the line and stalls at street-level zooms.
 */
export function flowImage(m: FlowMode, still: boolean): StyleImageInterface {
  const s = FLOW[m];
  const width = s.period * RATIO;
  const height = s.height * RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  let map: MapLibreMap | undefined;
  const image: StyleImageInterface & { data: Uint8ClampedArray } = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
    onAdd(m2) {
      map = m2;
    },
    render() {
      const offset = still ? 0 : ((performance.now() / 1000) * s.speed) % s.period;
      ctx.setTransform(RATIO, 0, 0, RATIO, 0, 0);
      ctx.clearRect(0, 0, s.period, s.height);
      // Draw the repeat twice so it wraps cleanly as it slides.
      draw(ctx, m, offset - s.period);
      draw(ctx, m, offset);
      image.data = ctx.getImageData(0, 0, width, height).data;
      if (!still) map?.triggerRepaint();
      return true;
    },
  };
  image.render?.();
  return image;
}

const swatches = new Map<FlowMode, React.CSSProperties>();

/** A legend swatch that moves like the line on the map: drawn from the same pattern, as CSS. */
export function swatchStyle(m: FlowMode): React.CSSProperties {
  const cached = swatches.get(m);
  if (cached) return cached;
  const s = FLOW[m];
  const canvas = document.createElement('canvas');
  canvas.width = s.period * RATIO;
  canvas.height = s.height * RATIO;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(RATIO, 0, 0, RATIO, 0, 0);
  draw(ctx, m, 0);
  const style: React.CSSProperties = {
    backgroundImage: `url(${canvas.toDataURL()})`,
    backgroundSize: `${s.period}px ${s.height}px`,
    backgroundRepeat: 'repeat-x',
    height: s.height,
    ['--flow-period' as string]: `${s.period}px`,
    ['--flow-duration' as string]: `${(s.period / s.speed).toFixed(2)}s`,
  };
  swatches.set(m, style);
  return style;
}
