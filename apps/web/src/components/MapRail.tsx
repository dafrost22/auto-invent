import { useEffect, useRef, useState } from 'react';
import type { World } from '@auto-invent/core';
import { MODE_LABEL, dayLong, minutes, miles } from '../lib/format';
import type { FlowMode } from '../lib/flow';
import type { DayRoute } from '../lib/route-model';
import { useCurrent } from '../lib/clock';
import { timeLeft } from '../lib/current';

type Props = {
  world: World;
  date: string;
  route: DayRoute;
  hotelId?: string;
  focus: number | null;
  walkKm: number;
  t: (ms: number) => string;
  onFocus: (trip: number | null) => void;
  onPick: (trip: number) => void;
  onStop: (placeId: string) => void;
  onSession: (sessionId: string) => void;
};

/** "7:05 AM" as a big time with a small AM/PM, departure-board style. */
function Clock({ text }: { text: string }) {
  const m = text.match(/^(.*?)\s?(AM|PM)$/i);
  return (
    <time className="rail-clock">
      {m ? m[1] : text}
      {m && <small>{m[2]}</small>}
    </time>
  );
}

/**
 * The day's route as a strip map beside the real one: your stops on a trunk line and, between
 * them, each trip with its leave-by time, mode and duration, its stretch of trunk moving in that
 * mode's pattern. Pointing at a trip lights it up on the map; clicking flies to it. On a phone it's
 * a sheet you pull up from the bottom.
 */
export function MapRail({ world, date, route, hotelId, focus, walkKm, t, onFocus, onPick, onStop, onSession }: Props) {
  const [open, setOpen] = useState(false);
  const name = (id: string) => world.places.get(id)?.name ?? id;
  // Today only: rows behind you are dimmed, the stop you're at or the trip you're on is lit.
  const { now, today, current } = useCurrent();
  const live = date === today && current.phase !== 'off';
  const nowItem = live ? current.item : null;
  const tripState = (n: number) => {
    const item = route.trips[n - 1]!.item;
    return !live ? '' : nowItem?.id === item.id ? 'is-now' : item.end <= now ? 'is-past' : '';
  };
  const stopState = (n: number) => {
    const entries = route.stops[n - 1]!.entries;
    if (!live) return '';
    const here = nowItem && nowItem.kind !== 'travel' && entries.some((e) => e.start === nowItem.start && e.end === nowItem.end && e.start <= now && e.end > now);
    return here ? 'is-now' : entries.every((e) => e.end <= now) ? 'is-past' : '';
  };
  // Open the list where you are in the day. Only the list scrolls, never the page behind it.
  const list = useRef<HTMLOListElement>(null);
  const nowKey = nowItem?.id ?? null;
  useEffect(() => {
    const el = list.current;
    const row = el?.querySelector<HTMLElement>('.rail-row.is-now');
    if (el && row) el.scrollTop = Math.max(0, row.offsetTop - el.offsetTop - el.clientHeight / 3);
  }, [date, nowKey]);
  const first = route.trips[0];
  const last = route.trips[route.trips.length - 1];

  // Interleave: hotel, trip, stop, trip, stop, ... trip, hotel.
  type Row = { kind: 'trip'; n: number } | { kind: 'stop'; n: number } | { kind: 'home'; at: 'start' | 'end' };
  const rows: Row[] = [];
  // The hotel rows only when they really come first or last: staying at your first venue (Wynn,
  // say), the day starts at that stop and the first trip leaves from it later.
  const firstStop = route.stops[0]?.entries[0]?.start ?? Number.POSITIVE_INFINITY;
  const lastStop = route.stops[route.stops.length - 1]?.entries[0]?.start ?? Number.NEGATIVE_INFINITY;
  if (first && first.item.leg.from === hotelId && first.item.start <= firstStop) rows.push({ kind: 'home', at: 'start' });
  let stopIdx = 0;
  for (const trip of route.trips) {
    while (stopIdx < route.stops.length && route.stops[stopIdx]!.entries[0]!.start < trip.item.start) rows.push({ kind: 'stop', n: route.stops[stopIdx++]!.n });
    rows.push({ kind: 'trip', n: trip.n });
  }
  while (stopIdx < route.stops.length) rows.push({ kind: 'stop', n: route.stops[stopIdx++]!.n });
  if (last && last.item.leg.to === hotelId && last.item.start >= lastStop) rows.push({ kind: 'home', at: 'end' });

  return (
    <aside className={`map-rail ${open ? 'is-open' : ''}`} aria-label="Today's route" onMouseLeave={() => onFocus(null)}>
      <button className="rail-handle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="rail-eyebrow">Route · {dayLong(date)}</span>
        <span className="rail-sum">
          {route.trips.length} trip{route.trips.length === 1 ? '' : 's'} · {miles(walkKm)} on foot
        </span>
      </button>
      <ol className="rail-list" ref={list}>
        {rows.map((r, k) => {
          if (r.kind === 'home') {
            const trip = r.at === 'start' ? first! : last!;
            return (
              <li key={`h${k}`} className={`rail-row rail-home ${r.at} ${live && (r.at === 'start' ? trip.item.leaveBy : trip.item.end) <= now ? 'is-past' : ''}`} onMouseEnter={() => onFocus(null)}>
                <span className="rail-time">
                  <Clock text={t(r.at === 'start' ? trip.item.leaveBy : trip.item.end)} />
                </span>
                <span className="rail-axis">
                  <span className="rail-node home" aria-hidden>
                    ⌂
                  </span>
                </span>
                <div className="rail-body">
                  <b>{name(hotelId!)}</b>
                  <small>{r.at === 'start' ? 'Your hotel: leave' : 'Back at your hotel'}</small>
                </div>
              </li>
            );
          }
          if (r.kind === 'stop') {
            const s = route.stops[r.n - 1]!;
            return (
              <li key={`s${r.n}`} className={`rail-row rail-stop ${stopState(r.n)}`} onMouseEnter={() => onFocus(null)}>
                <span className="rail-time">
                  <Clock text={t(s.entries[0]!.start)} />
                </span>
                <span className="rail-axis">
                  <button className="rail-node stop" onClick={() => onStop(s.placeId)} aria-label={`Show stop ${s.n}, ${name(s.placeId)}, on the map`}>
                    {s.n}
                  </button>
                </span>
                <div className="rail-body">
                  {stopState(r.n) === 'is-now' && nowItem && (
                    <span className="rail-now">
                      <span className="now-tag">Now</span> {timeLeft(nowItem.end, now)}
                    </span>
                  )}
                  <b>{name(s.placeId)}</b>
                  <ul>
                    {s.entries.map((e, i) => (
                      <li key={i} className={!live ? undefined : e.end <= now ? 'is-done' : nowItem && e.start === nowItem.start && e.end === nowItem.end && e.start <= now ? 'is-on' : undefined}>
                        {i > 0 && <time>{t(e.start)}</time>}
                        {e.sessionId ? (
                          <button className="linklike" onClick={() => onSession(e.sessionId!)}>
                            {e.code && <b>{e.code}</b>} {e.label}
                          </button>
                        ) : (
                          <span>{e.label}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            );
          }
          const trip = route.trips[r.n - 1]!;
          const { leg } = trip.item;
          const modes = trip.parts.map((p) => p.mode) as FlowMode[];
          const label = `Trip ${r.n}: ${MODE_LABEL[leg.mode]} from ${name(leg.from)} to ${name(leg.to)}, leave ${t(trip.item.leaveBy)}, ${minutes(leg.minutes)}`;
          return (
            <li
              key={`t${r.n}`}
              className={`rail-row rail-trip ${focus === r.n ? 'is-focus' : ''} ${focus !== null && focus !== r.n ? 'is-dim' : ''} ${tripState(r.n)}`}
              data-mode={leg.mode}
              role="button"
              tabIndex={0}
              aria-label={label}
              onMouseEnter={() => onFocus(r.n)}
              onFocus={() => onFocus(r.n)}
              onClick={() => onPick(r.n)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onPick(r.n);
                }
              }}
            >
              <span className="rail-time">
                <Clock text={t(trip.item.leaveBy)} />
              </span>
              <span className="rail-axis" aria-hidden>
                {modes.map((m, i) => (
                  <i key={i} className="trunk-seg" data-mode={m} />
                ))}
              </span>
              <div className="rail-body">
                {tripState(r.n) === 'is-now' && (
                  <span className="rail-now">
                    <span className="now-tag">On the way</span> arrive about {t(trip.item.end)}
                  </span>
                )}
                <b>
                  {MODE_LABEL[leg.mode]} <span className="rail-dur">{minutes(leg.minutes)}</span>
                </b>
                <small>
                  {name(leg.from)} <span className="rail-arrow">→</span> {name(leg.to)}
                </small>
                {(leg.mode === 'cab' || leg.late) && <small className="rail-why">{leg.late ? 'Tight connection' : leg.reason}</small>}
              </div>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
