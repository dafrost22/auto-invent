import { Fragment } from 'react';
import type { DayPlan, PlanItem, SessionItem } from '@auto-invent/core';
import { Armchair, Bus, Car, Footprints, TrainFront, Accessibility, Coffee, Hotel, Star, Check, X } from 'lucide-react';
import { MODE_COLOR, MODE_LABEL, minutes, placeName, relative, tf } from '../lib/format';
import { useCurrent } from '../lib/clock';
import { gapBefore, stateOf, timeLeft } from '../lib/current';
import { heldAfter, holdOf, isHeld, leaveEarlier } from '../lib/seat';
import { Lamp } from './NowStrip';
import { useStore } from '../lib/store';
import { EventOptions, PickBadge } from './EventOptions';
import { Where } from './Where';
import { routeOrder } from '../lib/route-order';

const MODE_ICON = { walk: Footprints, shuttle: Bus, monorail: TrainFront, bus: Bus, cab: Car, accessible: Accessibility, stay: Footprints } as const;

export function Agenda({ day }: { day: DayPlan }) {
  const world = useStore((s) => s.world);
  const catalog = useStore((s) => s.catalog);
  const select = useStore((s) => s.select);
  const checks = useStore((s) => s.checks);
  const setCheck = useStore((s) => s.setCheck);
  const reserve = useStore((s) => s.reserve);
  const schedule = useStore((s) => s.schedule);
  const drop = useStore((s) => s.dropCommitment);
  const t = tf(world);
  // Only today's agenda is lit: what's done is dimmed, the current thing carries the lamp.
  const { now, today, current } = useCurrent();
  const live = day.date === today ? current : null;
  const ordered = routeOrder(day.items);
  const gap = live ? gapBefore(ordered, live, now) : null;

  const state = (i: PlanItem) => (live ? stateOf(i, live, now) : 'later');
  /** The row's classes, with where it stands today. */
  const cls = (i: PlanItem, base = '') => {
    const st = state(i);
    return `${base} ${st === 'later' ? '' : `is-${st}`}`.trim() || undefined;
  };
  /** The lamp, part-way down the current row's stretch of rail. */
  const lamp = (i: PlanItem) => (live && state(i) === 'now' ? <span className="rail-lamp" style={{ '--p': live.progress } as React.CSSProperties}><Lamp /></span> : null);
  /** The line above a row's text that says how it stands: now, next, or time to leave. */
  const standing = (i: PlanItem, early = 0) => {
    const st = state(i);
    if (st === 'now') {
      return (
        <p className="standing">
          <span className="now-tag">{i.kind === 'travel' ? 'On the way' : 'Now'}</span>
          <span>{i.kind === 'travel' ? `arrive about ${t(i.end)}` : timeLeft(i.end, now)}</span>
        </p>
      );
    }
    if (st === 'next') {
      const h = isHeld(i, schedule) ? hold(i) : null;
      return (
        <p className="standing">
          <span className="next-tag">Next</span>
          <span>
            {relative(i.start, now)}
            {h?.state === 'ahead' ? `, be seated by ${t(h.by)}` : h?.state === 'go' ? ', be seated now' : ''}
          </span>
        </p>
      );
    }
    if (st === 'leave' && i.kind === 'travel') {
      return (
        <p className="standing">
          <span className="next-tag leave">Leave</span>
          <span>{relative(i.leaveBy - early * 60_000, now)}</span>
        </p>
      );
    }
    return null;
  };
  const anchor = (i: PlanItem) => (state(i) === 'now' ? { 'data-now-anchor': '' } : {});
  // A reserved seat is only held until a few minutes before the start. On another day the times are
  // simply stated; today they count down.
  const hold = (i: SessionItem) => holdOf(i, world, live ? now : Number.NEGATIVE_INFINITY);
  const seatLine = (i: SessionItem) => {
    const h = hold(i);
    const st = state(i);
    if (h.state === 'started' || st === 'now' || st === 'past') return null;
    return (
      <p className={`seat-hold is-${h.state}`}>
        <Armchair size={14} aria-hidden />
        {h.state === 'ahead' && (
          <span>
            Be seated by <b>{t(h.by)}</b>. Empty reserved seats go to walk-ups at {t(h.releasedAt)}.
          </span>
        )}
        {h.state === 'go' && (
          <span>
            <b>Be seated now.</b> Empty reserved seats go to walk-ups at {t(h.releasedAt)}, {relative(h.releasedAt, now)}.
          </span>
        )}
        {h.state === 'released' && <span>Empty reserved seats went to walk-ups at {t(h.releasedAt)}.</span>}
      </p>
    );
  };
  /** A trip planned before this rule can arrive too late for a reserved seat: how many minutes earlier it has to leave. */
  const earlyFor = (items: PlanItem[], k: number) => {
    const to = heldAfter(items, k, schedule);
    const trip = items[k]!;
    if (!to || state(trip) === 'past' || state(trip) === 'now') return { to: null, early: 0 };
    return { to, early: leaveEarlier(trip.end, hold(to)) };
  };

  const row = (i: PlanItem, k: number, items: PlanItem[]) => {
    const next = items[k + 1];
    const railColor = next?.kind === 'travel' ? MODE_COLOR[next.leg.mode] : 'var(--rule)';

    if (i.kind === 'hotel') {
      return (
        <li key={i.id} className={cls(i, 'small')}>
          <div className="time">{t(i.time)}</div>
          <div className="rail" style={{ '--rail': i.at === 'leave' ? railColor : 'transparent' } as React.CSSProperties}>
            <Hotel size={16} style={{ marginTop: '0.6rem', background: 'var(--paper)', position: 'relative' }} aria-hidden />
          </div>
          <div className="body">
            <b>{i.at === 'leave' ? `Leave ${placeName(world, i.placeId)}` : `Back at ${placeName(world, i.placeId)}`}</b>
          </div>
        </li>
      );
    }

    if (i.kind === 'travel') {
      const Icon = MODE_ICON[i.leg.mode];
      const { to: seatAt, early } = earlyFor(items, k);
      return (
        <li key={i.id} className={cls(i, 'leg')} {...anchor(i)}>
          <div className="time">
            <span className="leave">{t(i.leaveBy - early * 60_000)}</span>
            <small>leave by</small>
          </div>
          <div className={`rail ${i.leg.mode === 'walk' ? 'dashed' : ''}`} style={{ '--rail': MODE_COLOR[i.leg.mode] } as React.CSSProperties}>
            {lamp(i)}
          </div>
          <div className="body">
            {standing(i, early)}
            <div className="leg-line">
              <Icon size={16} color={MODE_COLOR[i.leg.mode]} aria-hidden />
              <span>
                <b>{MODE_LABEL[i.leg.mode]}</b> to {placeName(world, i.leg.to)},{' '}
                <span className="estimate" title="Estimated travel time">
                  about {minutes(i.leg.minutes)}
                </span>
                {i.leg.indoor ? ', indoors' : ''}
              </span>
            </div>
            {i.leg.steps.length > 1 && <div className="why">{i.leg.steps.join('. ')}.</div>}
            {(i.leg.mode === 'cab' || i.leg.mode === 'accessible' || i.leg.late) && <div className="why">{i.leg.reason}.</div>}
            {early > 0 && seatAt && (
              <div className="why seat-warn">
                <Armchair size={14} aria-hidden />
                <span>
                  You hold a seat at the other end: leaving by <b>{t(i.leaveBy - early * 60_000)}</b>, {early} min earlier than first planned, has you seated by {t(hold(seatAt).by)}.
                </span>
              </div>
            )}
          </div>
        </li>
      );
    }

    if (i.kind === 'meal') {
      return (
        <li key={i.id} className={cls(i, 'small')} {...anchor(i)}>
          <div className="time">{t(i.start)}</div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <Coffee size={15} style={{ marginTop: '0.55rem', background: 'var(--paper)', position: 'relative' }} aria-hidden />
            {lamp(i)}
          </div>
          <div className="body">
            {standing(i)}
            {i.boxed ? (
              <span>
                <b>Grab a boxed lunch</b> at {placeName(world, i.placeId)} on your way out
              </span>
            ) : (
              <span>
                <b>{i.meal === 'lunch' ? 'Lunch' : 'Breakfast'}</b> at {placeName(world, i.placeId)}{' '}
                <span className="muted estimate" title="Meal times and places are from prior years until AWS publishes 2026 details">
                  (prior-year info)
                </span>
              </span>
            )}
          </div>
        </li>
      );
    }

    if (i.kind === 'program') {
      return (
        <li key={i.id} className={cls(i, 'small')} {...anchor(i)}>
          <div className="time">{t(i.start)}</div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <span className="stop" style={{ borderColor: 'var(--sodium)' }} />
            {lamp(i)}
          </div>
          <div className="body">
            {standing(i)}
            <b>{i.title}</b>
            <div className="why">
              {t(i.start)}–{t(i.end)}
              {i.placeId && !i.virtual ? ` at ${placeName(world, i.placeId)}` : ''}
            </div>
          </div>
        </li>
      );
    }

    if (i.kind === 'commitment') {
      return (
        <li key={i.id} className={cls(i)} {...anchor(i)}>
          <div className="time">
            {t(i.start)}
            <small>{t(i.end)}</small>
          </div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <span className="stop" style={{ background: 'var(--ink)' }} />
            {lamp(i)}
          </div>
          <div className="body">
            {standing(i)}
            <h3>{i.title}</h3>
            <div className="meta">
              <Where commitmentId={i.commitmentId} placeId={i.placeId} />
              <PickBadge item={i} fallback={<span>Fixed</span>} />
              <button className="linklike remove" onClick={() => drop(i.commitmentId)}>
                Remove
              </button>
            </div>
            <EventOptions item={i} />
          </div>
        </li>
      );
    }

    const s = catalog?.byId.get(i.sessionId);
    const isReserved = i.reserved || schedule?.reserved.includes(i.sessionId);
    const check = checks[i.sessionId];
    return (
      <li key={i.id} className={cls(i)} {...anchor(i)}>
        <div className="time">
          {t(i.start)}
          <small>{t(i.end)}</small>
        </div>
        <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
          <span className={`stop ${i.anchor ? 'anchor' : ''}`} />
          {lamp(i)}
        </div>
        <div className="body">
          {standing(i)}
          <h3>
            <button onClick={() => select(i.sessionId)}>
              <span className={`tier ${i.tier}`} aria-label={`${i.tier} tier`} />
              {s?.title ?? i.sessionId}
            </button>
          </h3>
          <div className="meta">
            <span>{placeName(world, i.placeId)}</span>
            {s?.room && <span className="muted">{s.room}</span>}
            <span className="muted">
              {s?.code}, {s?.type}
              {s?.level ? `, ${s.level}` : ''}
            </span>
            {i.anchor && (
              <span className="badge">
                <Star size={11} aria-hidden /> Must-see
              </span>
            )}
            {isReserved && <span className="badge reserved">Reserved</span>}
            <PickBadge item={i} />
            {check && <span className="badge">{check === 'attended' ? 'Attended' : 'Skipped'}</span>}
          </div>
          {i.reasons[0] && <p className="why">{i.reasons.slice(0, 2).join('. ')}.</p>}
          {isReserved && seatLine(i)}
          <div className="row" style={{ marginTop: '0.45rem', gap: '0.4rem' }}>
            {!isReserved && (
              <span className="muted" style={{ fontSize: 'var(--t-xs)' }}>
                Be at the door by {t(i.arriveBy)}
              </span>
            )}
            {!isReserved && s?.reservable && s.seat !== 'walkUp' && (
              <button className="btn small" onClick={() => void reserve(i.sessionId)}>
                Reserve
              </button>
            )}
            <button className="icon-btn" title="Mark attended" aria-pressed={check === 'attended'} onClick={() => setCheck(i.sessionId, check === 'attended' ? null : 'attended')}>
              <Check size={15} />
            </button>
            <button className="icon-btn" title="Mark skipped" aria-pressed={check === 'skipped'} onClick={() => setCheck(i.sessionId, check === 'skipped' ? null : 'skipped')}>
              <X size={15} />
            </button>
          </div>
          <PlanB item={i} />
          <EventOptions item={i} />
        </div>
      </li>
    );
  };

  return (
    <ol className="agenda" aria-label="Your day, in order">
      {ordered.map((i, k, arr) => (
        <Fragment key={i.id}>
          {gap && live && i.id === gap.id && (
            // Between things: the lamp waits on the line, in front of whatever comes next.
            <li className="now-row" data-now-anchor="">
              <div className="time">{t(now)}</div>
              <div className="rail" style={{ '--rail': i.kind === 'travel' ? MODE_COLOR[i.leg.mode] : 'var(--rule)' } as React.CSSProperties}>
                <span className="rail-lamp" style={{ '--p': 0.5 } as React.CSSProperties}>
                  <Lamp />
                </span>
              </div>
              <div className="body">
                <span className="now-tag">Now</span>
                <span>
                  {(() => {
                    // Before a seat you hold, "free" ends when it's time to be in it, not when the session starts.
                    if (i.kind === 'travel') return `Free until ${t(i.leaveBy - earlyFor(arr, k).early * 60_000)}`;
                    const h = isHeld(i, schedule) ? hold(i) : null;
                    return !h ? `Free until ${t(i.start)}` : h.state === 'ahead' ? `Free until ${t(h.by)}` : 'Time to take your seat';
                  })()}
                </span>
              </div>
            </li>
          )}
          {row(i, k, arr)}
        </Fragment>
      ))}
    </ol>
  );
}

function PlanB({ item }: { item: SessionItem }) {
  const catalog = useStore((s) => s.catalog);
  const world = useStore((s) => s.world);
  const select = useStore((s) => s.select);
  const t = tf(world);
  if (!item.planB.length && !item.otherInstances.length) return null;
  return (
    <details className="planb">
      <summary>
        Plan B{item.planB.length ? ` (${item.planB.length})` : ''}
        {item.otherInstances.length ? `, also repeats ${item.otherInstances.length}×` : ''}
      </summary>
      {item.planB.length > 0 && (
        <ol>
          {item.planB.map((b) => {
            const s = catalog?.byId.get(b.sessionId);
            return (
              <li key={b.sessionId}>
                <button onClick={() => select(b.sessionId)}>{s?.title ?? b.sessionId}</button>{' '}
                <span className="muted">
                  {s ? `${t(s.start)}, ${placeName(world, s.venueId)}. ` : ''}
                  {b.reason}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {item.otherInstances.length > 0 && (
        <p className="muted">
          Same session also runs{' '}
          {item.otherInstances
            .map((id) => catalog?.byId.get(id))
            .filter(Boolean)
            .map((s) => `${new Date(s!.start).toLocaleDateString('en-US', { weekday: 'short', timeZone: world.tz })} ${t(s!.start)} at ${placeName(world, s!.venueId)}`)
            .join('; ')}
          .
        </p>
      )}
    </details>
  );
}
