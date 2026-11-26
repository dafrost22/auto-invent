import type { DayPlan, PlanItem, SessionItem } from '@auto-invent/core';
import { Bus, Car, Footprints, TrainFront, Accessibility, Coffee, Hotel, Star, Check, X } from 'lucide-react';
import { MODE_COLOR, MODE_LABEL, minutes, placeName, tf } from '../lib/format';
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

  const row = (i: PlanItem, k: number, items: PlanItem[]) => {
    const next = items[k + 1];
    const railColor = next?.kind === 'travel' ? MODE_COLOR[next.leg.mode] : 'var(--rule)';

    if (i.kind === 'hotel') {
      return (
        <li key={i.id} className="small">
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
      return (
        <li key={i.id} className="leg">
          <div className="time">
            <span className="leave">{t(i.leaveBy)}</span>
            <small>leave by</small>
          </div>
          <div className={`rail ${i.leg.mode === 'walk' ? 'dashed' : ''}`} style={{ '--rail': MODE_COLOR[i.leg.mode] } as React.CSSProperties} />
          <div className="body">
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
          </div>
        </li>
      );
    }

    if (i.kind === 'meal') {
      return (
        <li key={i.id} className="small">
          <div className="time">{t(i.start)}</div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <Coffee size={15} style={{ marginTop: '0.55rem', background: 'var(--paper)', position: 'relative' }} aria-hidden />
          </div>
          <div className="body">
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
        <li key={i.id} className="small">
          <div className="time">{t(i.start)}</div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <span className="stop" style={{ borderColor: 'var(--sodium)' }} />
          </div>
          <div className="body">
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
        <li key={i.id}>
          <div className="time">
            {t(i.start)}
            <small>{t(i.end)}</small>
          </div>
          <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
            <span className="stop" style={{ background: 'var(--ink)' }} />
          </div>
          <div className="body">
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
      <li key={i.id}>
        <div className="time">
          {t(i.start)}
          <small>{t(i.end)}</small>
        </div>
        <div className="rail" style={{ '--rail': railColor } as React.CSSProperties}>
          <span className={`stop ${i.anchor ? 'anchor' : ''}`} />
        </div>
        <div className="body">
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
          <div className="row" style={{ marginTop: '0.45rem', gap: '0.4rem' }}>
            <span className="muted" style={{ fontSize: 'var(--t-xs)' }}>
              Be at the door by {t(i.arriveBy)}
            </span>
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
      {routeOrder(day.items).map((i, k, arr) => row(i, k, arr))}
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
