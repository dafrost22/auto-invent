import { alternativesFor, commitmentRef, whereOf, zonedToEpoch } from '@auto-invent/core';
import { MODE_COLOR, dayNum, dayShort, miles, placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';
import { ReservationDay } from './ReservationDay';

export function WeekView() {
  const week = useStore((s) => s.week);
  const world = useStore((s) => s.world);
  const catalog = useStore((s) => s.catalog);
  const select = useStore((s) => s.select);
  const setDay = useStore((s) => s.setDay);
  const setView = useStore((s) => s.setView);
  const request = useStore((s) => s.request);
  if (!week) return null;
  const t = tf(world);
  const H0 = 7;
  const H1 = 22;
  const PX = 58; // pixels per hour
  const top = (date: string, ms: number) => ((ms - zonedToEpoch(date, `${String(H0).padStart(2, '0')}:00`, world.tz)) / 3_600_000) * PX;

  return (
    <>
    <ReservationDay />
    <div style={{ overflowX: 'auto' }}>
      <div className="week" style={{ '--days': week.days.length } as React.CSSProperties}>
        <div className="col-head" />
        {week.days.map((d) => (
          <div className="col-head" key={d.date}>
            <button
              onClick={() => {
                setDay(d.date);
                setView('day');
              }}
            >
              <h2>
                {dayShort(d.date)} {dayNum(d.date)}
              </h2>
            </button>
            <p>
              {d.stats.sessions} sessions, {miles(d.stats.walkKm)}, ~{d.stats.steps.toLocaleString()} steps
            </p>
          </div>
        ))}
        <div className="col" style={{ height: (H1 - H0) * PX, borderLeft: 0 }}>
          {Array.from({ length: H1 - H0 }, (_, h) => (
            <span key={h} className="hour-tag" style={{ top: h * PX }}>
              {((H0 + h + 11) % 12) + 1}
              {H0 + h < 12 ? 'am' : 'pm'}
            </span>
          ))}
        </div>
        {week.days.map((d) => (
          <div className="col" key={d.date} style={{ height: (H1 - H0) * PX }}>
            {Array.from({ length: H1 - H0 }, (_, h) => (
              <div key={h} className="hour" style={{ top: h * PX }} />
            ))}
            {d.items.map((i) => {
              const y = top(d.date, i.start);
              const h = Math.max(4, top(d.date, i.end) - y);
              if (y < 0 || y > (H1 - H0) * PX) return null;
              if (i.kind === 'session') {
                const s = catalog?.byId.get(i.sessionId);
                return (
                  <button
                    key={i.id}
                    className={`block session ${i.tier} ${i.anchor ? 'anchor' : ''}`}
                    style={{ top: y, height: h }}
                    onClick={() => select(i.sessionId)}
                    title={`${s?.title} (${t(i.start)}, ${placeName(world, i.placeId)})`}
                  >
                    <b>{s?.title}</b>
                    <br />
                    <span className="muted">{placeName(world, i.placeId)}</span>
                  </button>
                );
              }
              if (i.kind === 'travel') {
                return <div key={i.id} className="block travel" style={{ top: y, height: h, background: MODE_COLOR[i.leg.mode] }} title={`${i.leg.mode} to ${placeName(world, i.leg.to)}`} />;
              }
              if (i.kind === 'meal' && !i.boxed) {
                return (
                  <div key={i.id} className="block meal" style={{ top: y, height: h }}>
                    {i.meal}
                  </div>
                );
              }
              if (i.kind === 'commitment') {
                return (
                  <div
                    key={i.id}
                    className="block commitment"
                    style={{ top: y, height: h }}
                    title={`${i.title} (${t(i.start)}, ${whereOf(request?.commitments.find((c) => c.id === i.commitmentId) ?? {}, placeName(world, i.placeId))})`}
                  >
                    <b>{i.title}</b>
                    <small className="at">{whereOf(request?.commitments.find((c) => c.id === i.commitmentId) ?? {}, placeName(world, i.placeId))}</small>
                    {(() => {
                      const n = request && catalog ? alternativesFor(request, week, catalog, { ref: commitmentRef(i.commitmentId), start: i.start, end: i.end }).length : 0;
                      return n ? <small className="opts">+{n} option{n === 1 ? '' : 's'}</small> : null;
                    })()}
                  </div>
                );
              }
              if (i.kind === 'program') {
                return (
                  <div key={i.id} className="block program" style={{ top: y, height: h }}>
                    {i.title.replace(/ \(.*\)$/, '')}
                  </div>
                );
              }
              return null;
            })}
          </div>
        ))}
      </div>
    </div>
    </>
  );
}
