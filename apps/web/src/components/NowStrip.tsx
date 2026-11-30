import { ChevronRight } from 'lucide-react';
import { useCurrent } from '../lib/clock';
import { timeLeft, titleOf, whereIs } from '../lib/current';
import { placeName, relative, tf } from '../lib/format';
import { useStore } from '../lib/store';

/** The lit lamp: the one mark for "this is happening now", wherever it appears. */
export function Lamp({ off = false }: { off?: boolean }) {
  return <i className={`lamp ${off ? 'is-off' : ''}`} aria-hidden />;
}

/**
 * A sign across the top of every view that says what you are in right now, how long is left,
 * and, between things, what is next and when to leave. Tap it for the Now board.
 */
export function NowStrip() {
  const { now, day, current, preview } = useCurrent();
  const world = useStore((s) => s.world);
  const catalog = useStore((s) => s.catalog);
  const request = useStore((s) => s.request);
  const setView = useStore((s) => s.setView);
  const t = tf(world);

  // Always an element, so the app's rows stay where they are.
  if (!day || current.phase === 'off' || current.phase === 'after') return <div />;

  const { item, nextStop, leg } = current;
  const toLeave = leg && leg.start > now ? leg : null;
  let label: string;
  let title: string;
  let where = '';
  let count: string;
  let then = '';

  if (item?.kind === 'travel') {
    label = 'On the way';
    title = titleOf(item, catalog, world);
    where = nextStop && nextStop.placeId === item.leg.to ? `for ${titleOf(nextStop, catalog, world)}` : '';
    count = `arrive ${t(item.end)}`;
  } else if (item) {
    label = 'Now';
    title = titleOf(item, catalog, world);
    where = whereIs(item, catalog, world, request);
    count = timeLeft(item.end, now);
    then = toLeave ? `then leave by ${t(toLeave.leaveBy)}` : nextStop ? `next ${t(nextStop.start)}` : '';
  } else {
    const next = nextStop ?? leg ?? current.upcoming;
    if (!next) return <div />;
    label = current.phase === 'before' ? 'First' : 'Next';
    title = titleOf(next, catalog, world);
    where = next.kind === 'travel' ? `from ${placeName(world, next.leg.from)}` : `${t(next.start)}${whereIs(next, catalog, world, request) ? `, ${whereIs(next, catalog, world, request)}` : ''}`;
    count = toLeave ? `leave ${relative(toLeave.leaveBy, now)}` : relative(next.start, now);
  }

  return (
    <button className={`now-strip ${item ? 'is-on' : 'is-waiting'}`} onClick={() => setView('now')} aria-label={`${label}: ${title}${where ? `, ${where}` : ''}. ${count}. Open the Now board`}>
      <span className="now-strip-label">
        <Lamp off={!item} />
        {label}
      </span>
      <span className="now-strip-what">
        <b>{title}</b>
        {where && <span className="now-strip-where">{where}</span>}
      </span>
      {preview && <span className="now-strip-preview">Preview {t(now)}</span>}
      {then && <span className="now-strip-then">{then}</span>}
      <span className="now-strip-count">{count}</span>
      <ChevronRight size={16} aria-hidden />
      {item && <i className="now-strip-progress" style={{ width: `${current.progress * 100}%` }} aria-hidden />}
    </button>
  );
}
