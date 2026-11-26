import { useMemo } from 'react';
import { reservationList } from '@auto-invent/core';
import { dayShort, placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';

/**
 * Reservation day: the order to reserve your plan in (hands-on formats fill first), with each
 * slot's backups, and a way to put the plan (optionally with backups) in your re:Invent favorites.
 * Reserving itself stays yours: each Reserve opens a confirmation, one session at a time.
 */
export function ReservationDay() {
  const s = useStore();
  const { week, catalog, scores, world, schedule } = s;
  const t = tf(world);
  const list = useMemo(() => (week && catalog ? reservationList(week, catalog, scores, schedule?.reserved ?? []) : []), [week, catalog, scores, schedule]);
  if (!week || !catalog || list.length === 0) return null;
  const title = (id: string) => catalog.byId.get(id)?.title ?? id;
  const code = (id: string) => catalog.byId.get(id)?.code ?? '';
  const when = (id: string) => {
    const x = catalog.byId.get(id);
    return x ? `${dayShort(x.date)} ${t(x.start)}, ${placeName(world, x.venueId)}` : '';
  };
  const apiOpen = s.now() >= Date.parse('2026-10-08T07:00:00Z');
  const reserved = new Set(schedule?.reserved ?? []);

  const copy = () => {
    const text = list
      .map((slot, i) => `${i + 1}. ${code(slot.sessionId)} ${title(slot.sessionId)} (${when(slot.sessionId)}). ${slot.why}.${slot.backups.length ? `\n   If full: ${slot.backups.map((b) => `${code(b)} ${title(b)}`).join('; ')}` : ''}`)
      .join('\n');
    void navigator.clipboard?.writeText(text).then(() => s.toast('Copied your reservation list.', 'ok'));
  };

  return (
    <section className="reserve-day" aria-labelledby="reserve-day-title">
      <div className="reserve-head">
        <div>
          <h2 id="reserve-day-title">{apiOpen ? 'Not reserved yet' : 'Reservation day'}</h2>
          {apiOpen ? (
            <p className="muted">
              These planned sessions don't have a seat yet. Seats free up when people cancel, so a full session is worth another try later. If one is
              full, take a backup that still has room.
            </p>
          ) : (
            <p className="muted">
              Reserved seating opens <b>October 6</b> in the re:Invent app and attendee portal, in two waves: half the seats at <b>9:00 AM PDT</b> and the
              rest at <b>5:00 PM PDT</b>. auto:Invent can reserve for you from October 8. Reserve in this order: hands-on formats fill first. If one is
              full, take a backup, then try the original again at 5:00 PM.
            </p>
          )}
        </div>
        <div className="row">
          <button
            className="btn primary"
            disabled={!!s.busy}
            title="Your re:Invent favorites become exactly your planned sessions (plus any you chose to keep), so the official app shows what to reserve."
            onClick={() => void s.sync({ includeTravel: false, includeCommitments: false, includeMeals: false, includeBackups: false, personalTime: false })}
          >
            Favorite my plan in re:Invent
          </button>
          <button
            className="btn quiet"
            disabled={!!s.busy}
            onClick={() => void s.sync({ includeTravel: false, includeCommitments: false, includeMeals: false, includeBackups: true, personalTime: false })}
          >
            Include backups too
          </button>
          <button className="btn quiet" onClick={copy}>
            Copy the list
          </button>
        </div>
      </div>
      <ol className="reserve-list">
        {list.map((slot, n) => (
          <li key={slot.sessionId}>
            <span className="order" aria-hidden>
              {n + 1}
            </span>
            <div>
              <button className="linklike" onClick={() => s.select(slot.sessionId)}>
                <b>{title(slot.sessionId)}</b>
              </button>{' '}
              <span className="muted">
                {code(slot.sessionId)}, {when(slot.sessionId)}. {slot.why}.
              </span>
              {slot.backups.length > 0 && (
                <div className="muted backups">
                  If full:{' '}
                  {slot.backups.map((b, k) => (
                    <span key={b}>
                      {k > 0 ? '; ' : ''}
                      <button className="linklike" onClick={() => s.select(b)}>
                        {title(b)}
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
            {reserved.has(slot.sessionId) ? (
              <span className="badge reserved">Reserved</span>
            ) : (
              <button className="btn small" onClick={() => void s.reserve(slot.sessionId)} title={apiOpen ? 'Reserve this session' : 'Opens through auto:Invent on October 8'}>
                Reserve
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
