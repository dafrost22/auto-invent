import { useEffect } from 'react';
import { epochToLocal, localDate, zonedToEpoch, type SessionItem } from '@auto-invent/core';
import { LocateFixed } from 'lucide-react';
import { haversineKm } from '@auto-invent/core';
import { MODE_LABEL, dayLong, minutes, placeName, relative, tf } from '../lib/format';
import { EVENT_DAYS, useStore } from '../lib/store';
import { NowOptions } from './EventOptions';
import { useCurrent } from '../lib/clock';
import { timeLeft, titleOf, whereIs, type Stop } from '../lib/current';
import { Lamp } from './NowStrip';

/** Live mode, phone-first: Now / Next / Leave by, like a departure board. */
export function NowView() {
  const s = useStore();
  const { world, week, catalog } = s;
  const t = tf(world);
  // The same clock and the same reading of the day as every other view.
  const { now, today: date, current: next } = useCurrent();

  // Before the event, preview live mode at a simulated time.
  useEffect(() => {
    const firstDay = week?.days[0]?.date ?? EVENT_DAYS[0]!;
    if (s.simNow === null && localDate(Date.now(), world.tz) < firstDay) s.setSimNow(zonedToEpoch(firstDay, '10:10', world.tz));
    else s.refreshNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [week]);

  const here = s.currentPlace();
  const title = (i: Stop | null) => (i ? titleOf(i, catalog, world) : '');
  // On the trip already: what matters is when you get there, not when you should have left.
  const underWay = !!next.leg && next.leg.start <= now;

  const locate = () => {
    navigator.geolocation?.getCurrentPosition(
      (pos) => {
        const p: [number, number] = [pos.coords.longitude, pos.coords.latitude];
        const nearest = [...world.properties].sort((a, b) => haversineKm(p, a.point) - haversineKm(p, b.point))[0];
        if (nearest && haversineKm(p, nearest.point) < 0.6) s.setHere(nearest.id);
        else s.toast('You don’t seem to be on the Strip campus. Pick where you are instead.', 'warn');
      },
      () => s.toast('Location isn’t available. Pick where you are instead.', 'warn'),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  if (!week) return null;
  const local = epochToLocal(now, world.tz);
  const nextSession = next.nextStop?.kind === 'session' ? (next.nextStop as SessionItem) : null;
  // What else is held for the time of the thing you're heading to, or the one you're at.
  const fixed = (i: typeof next.item) => (i?.kind === 'commitment' || i?.kind === 'session' ? i : null);
  // A property isn't enough to find an event: say which venue or room.
  const stop = next.nextStop;
  const nextRoom = stop?.kind === 'commitment' ? s.request?.commitments.find((c) => c.id === stop.commitmentId)?.room : undefined;
  const eventNow = fixed(next.nextStop) ?? fixed(next.item);
  const nowWhere = next.item ? whereIs(next.item, catalog, world, s.request) : '';

  return (
    <div className="now">
      <section className="board" aria-live="polite">
        {next.item && (
          <div className="board-now">
            <div className="board-now-head">
              <span className="board-now-label">
                <Lamp />
                {next.item.kind === 'travel' ? 'On the way' : 'Now'}
              </span>
              <span className="board-now-left">{next.item.kind === 'travel' ? `arrive about ${t(next.item.end)}` : timeLeft(next.item.end, now)}</span>
            </div>
            <p className="board-now-what">{titleOf(next.item, catalog, world)}</p>
            {next.item.kind !== 'travel' && (
              <p className="board-now-where">
                {nowWhere ? `${nowWhere}, until ` : 'Until '}
                {t(next.item.end)}
              </p>
            )}
            <div className="board-now-progress" role="presentation">
              <i style={{ width: `${next.progress * 100}%` }} />
            </div>
          </div>
        )}
        {next.leg ? (
          <>
            <div className="leave">
              <span className="big">{t(underWay ? next.leg.end : next.leg.leaveBy)}</span>
              <span className="in">{underWay ? `Arrive, ${relative(next.leg.end, now)}` : `Leave by, ${relative(next.leg.leaveBy, now)}`}</span>
            </div>
            <h2>{title(next.nextStop) || placeName(world, next.leg.leg.to)}</h2>
            <div className="how">
              <span>
                {MODE_LABEL[next.leg.leg.mode]} to {placeName(world, next.leg.leg.to)}, about {minutes(next.leg.leg.minutes)}. {next.leg.leg.reason}.
              </span>
              {next.leg.leg.steps.length > 1 && <span>{next.leg.leg.steps.join('. ')}.</span>}
              {next.nextStop && <span>Starts {t(next.nextStop.start)}{nextSession ? `, be at the door by ${t(nextSession.arriveBy)}` : ''}.</span>}
              {nextRoom && <span className="room">It’s at {nextRoom}.</span>}
            </div>
          </>
        ) : next.nextStop ? (
          <>
            <div className="leave">
              <span className="big">{t(next.nextStop.start)}</span>
              <span className="in">Next, {relative(next.nextStop.start, now)}</span>
            </div>
            <h2>{title(next.nextStop)}</h2>
            <div className="how">
              <span>Same venue as you: {placeName(world, 'placeId' in next.nextStop ? next.nextStop.placeId : here)}.</span>
              {nextRoom && <span className="room">It’s at {nextRoom}.</span>}
            </div>
          </>
        ) : (
          <>
            <div className="leave">
              <span className="big">Free</span>
              <span className="in">Nothing else planned today</span>
            </div>
            <div className="how">
              <span>Ask “what now?” for something worth doing nearby, or head back to {placeName(world, s.request?.hotelId)}.</span>
            </div>
          </>
        )}
        {eventNow && <NowOptions item={eventNow} />}
        <div className="actions" role="group" aria-label="Running late">
          <span style={{ alignSelf: 'center', fontWeight: 700, fontSize: 'var(--t-s)' }}>Running late:</span>
          {[10, 20, 30].map((m) => (
            <button key={m} className="btn sodium" onClick={() => s.runningLate(m)}>
              {m} min
            </button>
          ))}
        </div>
        <div className="actions">
          {nextSession && (
            <button className="btn" onClick={() => s.sessionFull(nextSession.sessionId)}>
              It’s full
            </button>
          )}
          {nextSession && (
            <button className="btn" onClick={() => s.select(nextSession.sessionId)}>
              Session details
            </button>
          )}
        </div>
      </section>

      <details className="sim-wrap" open={s.simNow !== null && typeof window !== 'undefined' && window.innerWidth > 900}>
        <summary>
          {s.simNow !== null ? 'Previewing' : 'Now'}: {dayLong(date)}, {t(now)} at {placeName(world, here)}. Change
        </summary>
        <div className="sim" role="group" aria-label="Where and when">
        <span>
          {s.simNow !== null ? 'Previewing' : 'Now'}: <b>{dayLong(date)}</b>, <b>{t(now)}</b> at
        </span>
        <select className="input" style={{ width: 'auto' }} value={here} onChange={(e) => s.setHere(e.target.value)} aria-label="Where you are">
          {[...world.places.values()]
            .filter((p) => p.kind === 'property' || p.category === 'event-grounds')
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
        <button className="btn small quiet" onClick={locate}>
          <LocateFixed size={14} /> Use my location
        </button>
        <span style={{ marginLeft: 'auto' }} />
        <select className="input" style={{ width: 'auto' }} value={date} onChange={(e) => s.setSimNow(zonedToEpoch(e.target.value, local.time, world.tz))} aria-label="Preview day">
          {week.days.map((d) => (
            <option key={d.date} value={d.date}>
              {dayLong(d.date)}
            </option>
          ))}
        </select>
        <input
          className="input"
          type="time"
          style={{ width: 'auto' }}
          value={local.time}
          onChange={(e) => e.target.value && s.setSimNow(zonedToEpoch(date, e.target.value, world.tz))}
          aria-label="Preview time"
        />
        {s.simNow !== null && (
          <button className="btn small quiet" onClick={() => s.setSimNow(null)}>
            Use real time
          </button>
        )}
      </div>
      </details>



      {nextSession && nextSession.planB.length > 0 && (
        <section>
          <h2 style={{ fontSize: 'var(--t-l)', fontWeight: 800, marginBottom: '0.25rem' }}>Plan B for {t(nextSession.start)}</h2>
          <ul className="options">
            {nextSession.planB.map((b) => {
              const ss = catalog?.byId.get(b.sessionId);
              return (
                <li key={b.sessionId}>
                  <span className="t">{ss ? t(ss.start) : ''}</span>
                  <div>
                    <b>{ss?.title}</b>
                    <div className="muted" style={{ fontSize: 'var(--t-s)' }}>
                      {placeName(world, ss?.venueId)}. {b.reason}
                    </div>
                  </div>
                  <button className="btn small" onClick={() => s.select(b.sessionId)}>
                    Details
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section>
        <h2 style={{ fontSize: 'var(--t-l)', fontWeight: 800, marginBottom: '0.25rem' }}>What now?</h2>
        <p className="muted" style={{ fontSize: 'var(--t-s)' }}>
          Things you can reach from {placeName(world, here)} and still make your next fixed item.
        </p>
        <ul className="options">
          {s.nowOptions.map((o, k) => (
            <li key={k}>
              <span className="t">{t(o.start)}</span>
              <div>
                <b>{o.title}</b>
                <div className="muted" style={{ fontSize: 'var(--t-s)' }}>
                  {o.placeId ? placeName(world, o.placeId) : ''}
                  {o.leg && o.leg.mode !== 'stay' ? `, ${MODE_LABEL[o.leg.mode].toLowerCase()} ${Math.round(o.leg.minutes)} min` : ''}. {o.reason}
                </div>
              </div>
              {o.sessionId ? (
                <button className="btn small" onClick={() => s.select(o.sessionId!)}>
                  Details
                </button>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
