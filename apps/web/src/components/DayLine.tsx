import { useMemo } from 'react';
import { zonedToEpoch, type DayPlan, type PlanItem } from '@auto-invent/core';
import { MODE_COLOR, placeName } from '../lib/format';
import { useStore } from '../lib/store';
import { useCurrent } from '../lib/clock';
import { placeNow } from '../lib/current';

/**
 * The day line: a train-timetable graph (after Marey) of the attendee's day.
 * Rows are places ordered north → south along the Strip; x is time. Sessions are bars on
 * their venue's row, travel legs are slanted lines colored by mode, so a cross-Strip hop
 * reads as a long diagonal at a glance.
 */
export function DayLine({ day, animate = true }: { day: DayPlan; animate?: boolean }) {
  const world = useStore((s) => s.world);
  const catalog = useStore((s) => s.catalog);
  const hotelId = useStore((s) => s.request?.hotelId);
  const select = useStore((s) => s.select);
  const { now, today, current } = useCurrent();
  const live = day.date === today ? current : null;

  const model = useMemo(() => {
    const placeIds = new Set<string>();
    for (const i of day.items) {
      if ('placeId' in i && i.placeId) placeIds.add(i.placeId);
      if (i.kind === 'travel') {
        placeIds.add(i.leg.from);
        placeIds.add(i.leg.to);
      }
    }
    // Always show the venues, so empty rows show where you're not going.
    for (const p of world.properties) if (p.role !== 'hotel') placeIds.add(p.id);
    if (hotelId) placeIds.add(hotelId);
    const rows = [...placeIds]
      .map((id) => world.places.get(id))
      .filter((p): p is NonNullable<typeof p> => !!p)
      .sort((a, b) => b.point[1] - a.point[1]); // north first

    const starts = day.items.map((i) => i.start);
    const ends = day.items.map((i) => i.end);
    const t0 = Math.min(zonedToEpoch(day.date, '07:00', world.tz), ...starts);
    const t1 = Math.max(zonedToEpoch(day.date, '18:30', world.tz), ...ends);
    return { rows, t0: Math.floor(t0 / 3_600_000) * 3_600_000, t1: Math.ceil(t1 / 3_600_000) * 3_600_000 };
  }, [day, world, hotelId]);

  const W = 900;
  const LABEL = 118;
  const ROW = 26;
  const TOP = 22;
  const H = TOP + model.rows.length * ROW + 8;
  const x = (t: number) => LABEL + ((t - model.t0) / (model.t1 - model.t0)) * (W - LABEL - 8);
  const rowIndex = new Map(model.rows.map((r, i) => [r.id, i]));
  const y = (id: string | null | undefined) => TOP + (rowIndex.get(id ?? '') ?? 0) * ROW + ROW / 2;

  const hours: number[] = [];
  for (let t = model.t0; t <= model.t1; t += 3_600_000) hours.push(t);

  // The continuous route: stays are horizontal, travel is diagonal.
  const segments: Array<{ d: string; color: string; dash?: string; width: number; key: string }> = [];
  let prev = null as { t: number; place: string } | null;
  const located = day.items.filter((i) => i.kind !== 'meal' || !i.boxed);
  for (const i of located) {
    if (i.kind === 'travel') {
      if (prev && prev.place === i.leg.from && i.start > prev.t) {
        segments.push({ key: `w-${i.id}`, d: `M${x(prev.t)},${y(prev.place)} H${x(i.start)}`, color: 'var(--rule-strong)', width: 2 });
      }
      segments.push({
        key: i.id,
        d: `M${x(i.start)},${y(i.leg.from)} L${x(i.end)},${y(i.leg.to)}`,
        color: MODE_COLOR[i.leg.mode],
        width: 3.5,
        ...(i.leg.mode === 'walk' ? { dash: '1 6' } : i.leg.mode === 'cab' ? { dash: '6 4' } : {}),
      });
      prev = { t: i.end, place: i.leg.to };
    } else if ('placeId' in i && i.placeId) {
      if (prev && prev.place === i.placeId && i.start > prev.t) {
        segments.push({ key: `w-${i.id}`, d: `M${x(prev.t)},${y(prev.place)} H${x(i.start)}`, color: 'var(--rule-strong)', width: 2 });
      }
      prev = { t: Math.max(prev?.t ?? 0, i.end), place: i.placeId };
    }
  }

  const bar = (i: PlanItem) => {
    if (i.kind === 'session') {
      const s = catalog?.byId.get(i.sessionId);
      const fill = i.tier === 'must' ? 'var(--must)' : i.tier === 'want' ? 'var(--want)' : 'var(--nice)';
      return (
        <g key={i.id} role="button" tabIndex={0} onClick={() => select(i.sessionId)} onKeyDown={(e) => e.key === 'Enter' && select(i.sessionId)} style={{ cursor: 'pointer' }}>
          <title>{s?.title}</title>
          <rect x={x(i.start)} y={y(i.placeId) - 7} width={Math.max(4, x(i.end) - x(i.start))} height={14} rx={3} fill={fill} />
          {i.anchor && <circle cx={x(i.start) + 7} cy={y(i.placeId)} r={3.2} fill="var(--sodium)" />}
        </g>
      );
    }
    if (i.kind === 'commitment') {
      return <rect key={i.id} x={x(i.start)} y={y(i.placeId) - 7} width={Math.max(4, x(i.end) - x(i.start))} height={14} rx={3} fill="none" stroke="var(--ink)" strokeWidth={2} />;
    }
    if (i.kind === 'meal' && !i.boxed) {
      return <rect key={i.id} x={x(i.start)} y={y(i.placeId) - 4} width={Math.max(3, x(i.end) - x(i.start))} height={8} rx={2} fill="var(--rule-strong)" opacity={0.7} />;
    }
    if (i.kind === 'program' && i.placeId) {
      return <rect key={i.id} x={x(i.start)} y={y(i.placeId) - 7} width={Math.max(4, x(i.end) - x(i.start))} height={14} rx={3} fill="none" stroke="var(--sodium)" strokeWidth={2} strokeDasharray="3 3" />;
    }
    return null;
  };

  const inDay = !!live && now >= model.t0 && now <= model.t1;
  // The lamp sits on your route where the plan has you: on a venue's row, or part-way down a trip's slope.
  const spot = inDay && live ? placeNow(day, live, now) : null;
  const known = (id: string) => rowIndex.has(id);
  const lampY = !spot ? null : 'at' in spot ? (known(spot.at) ? y(spot.at) : null) : known(spot.from) && known(spot.to) ? y(spot.from) + (y(spot.to) - y(spot.from)) * spot.progress : null;
  const on = live?.item && live.item.kind !== 'travel' && live.item.placeId && known(live.item.placeId) ? live.item : null;

  return (
    <figure className="dayline" aria-label={`Day line for ${day.date}: where you are through the day, north to south along the Strip`}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img">
        {hours.map((t) => (
          <g key={t}>
            <line className="hour-rule" x1={x(t)} x2={x(t)} y1={TOP - 6} y2={H - 4} />
            <text className="hour-label" x={x(t)} y={12} textAnchor="middle">
              {new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: world.tz }).format(t).replace(' ', '').toLowerCase()}
            </text>
          </g>
        ))}
        {model.rows.map((r) => (
          <g key={r.id}>
            <line className={`station-rule ${r.role !== 'hotel' ? 'venue' : ''}`} x1={LABEL} x2={W - 8} y1={y(r.id)} y2={y(r.id)} />
            <text className={`station-label ${r.id === hotelId ? 'home' : ''}`} x={LABEL - 10} y={y(r.id) + 4} textAnchor="end">
              {r.id === hotelId ? `${shortName(placeName(world, r.id))} (you)` : shortName(placeName(world, r.id))}
            </text>
          </g>
        ))}
        {segments.map((s) => (
          <path
            key={s.key + day.date}
            className={`route ${animate ? 'draw' : ''}`}
            d={s.d}
            stroke={s.color}
            strokeWidth={s.width}
            {...(s.dash ? { strokeDasharray: s.dash } : {})}
            style={animate && !s.dash ? ({ '--len': 1200 } as React.CSSProperties) : undefined}
          />
        ))}
        {day.items.map(bar)}
        {on && <rect className="now-bar" x={x(on.start) - 3} y={y(on.placeId) - 10} width={Math.max(4, x(on.end) - x(on.start)) + 6} height={20} rx={5} />}
        {inDay && <line className="now-line" x1={x(now)} x2={x(now)} y1={TOP - 8} y2={H - 2} />}
        {inDay && lampY !== null && (
          <g className="now-lamp" transform={`translate(${x(now)} ${lampY})`}>
            <circle className="halo" r={6} />
            <circle className="bulb" r={6} />
          </g>
        )}
      </svg>
    </figure>
  );
}

function shortName(n: string): string {
  return n.replace(/^The /, '').replace(' Las Vegas', '').replace(' Hotel & Casino', '').replace(' Resort & Casino', '');
}
