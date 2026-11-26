import { useMemo, useState } from 'react';
import { alternativesFor, cleanRoom, commitmentRef, epochToLocal, zonedToEpoch, type Alternative, type CommitmentItem, type SessionItem } from '@auto-invent/core';
import { CornerUpRight, Plus, X } from 'lucide-react';
import { placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';
import { Where } from './Where';

/** Something the plan routes to that other things can clash with. */
type Pick = CommitmentItem | SessionItem;
const refOf = (i: Pick) => (i.kind === 'commitment' ? commitmentRef(i.commitmentId) : i.sessionId);

/** Events and parties can be given more options from here; meetings, flights and sessions can't. */
const canAddOption = (i: Pick): i is CommitmentItem => i.kind === 'commitment' && (i.commitmentKind === 'event' || i.commitmentKind === 'party');

/** Everything else the attendee holds for the time `item` is planned in. */
export function useAlternatives(item: Pick): Alternative[] {
  const request = useStore((s) => s.request);
  const week = useStore((s) => s.week);
  const catalog = useStore((s) => s.catalog);
  const ref = refOf(item);
  return useMemo(
    () => (request && catalog ? alternativesFor(request, week, catalog, { ref, start: item.start, end: item.end }) : []),
    [request, week, catalog, ref, item.start, item.end],
  );
}

/** "Your pick of 3" on the item the plan routes to, when other things are held for its time. */
export function PickBadge({ item, fallback = null }: { item: Pick; fallback?: React.ReactNode }) {
  const n = useAlternatives(item).length;
  return n ? <span className="badge pick">Your pick of {n + 1}</span> : <>{fallback}</>;
}

/**
 * What else is held for a planned item's time, styled like the exits on a guide sign: the plan
 * (and its travel) goes to the pick above, and each alternative is one Switch away. They can be
 * other events signed up for at once, a commitment that clashes with a session, or a session
 * with a reserved seat. Switching sets the old pick aside; it never cancels or removes anything,
 * and it shows as a diff before it's applied, like any other change.
 */
export function EventOptions({ item }: { item: Pick }) {
  const world = useStore((s) => s.world);
  const pickInstead = useStore((s) => s.pickInstead);
  const drop = useStore((s) => s.dropCommitment);
  const select = useStore((s) => s.select);
  const [adding, setAdding] = useState(false);
  const t = tf(world);
  const others = useAlternatives(item);
  if (!others.length && !canAddOption(item)) return null;

  return (
    <div className="event-options">
      {others.length > 0 && (
        <section className="options-sign" aria-label="Also held for this time">
          <header>
            <span className="tab" aria-hidden />
            Or instead ({others.length} more)
          </header>
          <ul>
            {others.map((o) => (
              <li key={o.ref}>
                <CornerUpRight size={15} className="exit" aria-hidden />
                <div className="what">
                  {o.kind === 'session' ? (
                    <button className="title" onClick={() => select(o.id)}>
                      {o.title}
                    </button>
                  ) : (
                    <b>{o.title}</b>
                  )}
                  <small>
                    {t(o.start)}–{t(o.end)},{' '}
                    {o.kind === 'commitment' && o.placeId ? (
                      <Where commitmentId={o.id} placeId={o.placeId} compact />
                    ) : (
                      <>
                        <span className="place">{placeName(world, o.placeId)}</span>
                        {o.room ? `, ${o.room}` : ''}
                      </>
                    )}
                    {o.reserved && <span className="badge reserved">Seat reserved</span>}
                    {!o.reserved && o.mustSee && <span className="badge">Must-see</span>}
                  </small>
                </div>
                <button className="btn small" onClick={() => pickInstead(o.ref)} aria-label={`Switch to ${o.title}`}>
                  Switch
                </button>
                {o.kind === 'commitment' ? (
                  <button className="icon-btn small" title={`Remove ${o.title}`} aria-label={`Remove ${o.title}`} onClick={() => drop(o.id)}>
                    <X size={14} />
                  </button>
                ) : (
                  <span aria-hidden />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {canAddOption(item) &&
        (adding ? (
          <OptionForm item={item} onDone={() => setAdding(false)} />
        ) : (
          <button className="add-option" onClick={() => setAdding(true)}>
            <Plus size={14} aria-hidden /> Another event at this time
          </button>
        ))}
    </div>
  );
}

/** Adds another option for the same slot. It defaults to the same times and stays an option until you switch. */
function OptionForm({ item, onDone }: { item: CommitmentItem; onDone: () => void }) {
  const world = useStore((s) => s.world);
  const addOptionTo = useStore((s) => s.addOptionTo);
  const start = epochToLocal(item.start, world.tz);
  const [title, setTitle] = useState('');
  const [room, setRoom] = useState('');
  const [placeId, setPlaceId] = useState(item.placeId);
  const [from, setFrom] = useState(start.time);
  const [to, setTo] = useState(epochToLocal(item.end, world.tz).time);
  const groups = useMemo(() => {
    const all = [...world.places.values()].filter((p) => p.kind !== 'point').sort((a, b) => a.name.localeCompare(b.name));
    return [
      { label: 'Session venues', places: all.filter((p) => p.role && p.role !== 'hotel') },
      { label: 'Hotels', places: all.filter((p) => p.role === 'hotel') },
      { label: 'Other places', places: all.filter((p) => !p.role) },
    ].filter((g) => g.places.length);
  }, [world]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const s = zonedToEpoch(start.date, from, world.tz);
    let end = zonedToEpoch(start.date, to, world.tz);
    if (end <= s) end += 24 * 60 * 60_000; // ends after midnight
    const where = cleanRoom(room);
    addOptionTo(item.commitmentId, { title: title.trim(), start: s, end, placeId, kind: item.commitmentKind, ...(where ? { room: where } : {}) });
    onDone();
  };

  return (
    <form className="option-form" onSubmit={submit} aria-label="Add another option for this time">
      <label className="field name">
        <span>Event</span>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Partner happy hour" required autoFocus />
      </label>
      <label className="field">
        <span>Venue or room</span>
        <input className="input" value={room} maxLength={80} onChange={(e) => setRoom(e.target.value)} placeholder="e.g. Rooftop Bar" />
      </label>
      <label className="field">
        <span>At</span>
        <select className="input" value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="field">
        <span>From</span>
        <input className="input" type="time" value={from} onChange={(e) => setFrom(e.target.value)} required />
      </label>
      <label className="field">
        <span>To</span>
        <input className="input" type="time" value={to} onChange={(e) => setTo(e.target.value)} required />
      </label>
      <div className="row">
        <button className="btn small primary" type="submit" disabled={!title.trim()}>
          Add option
        </button>
        <button className="btn small quiet" type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** On the departure board: switch what you're heading to (or at) for something else held at that time, in one tap. */
export function NowOptions({ item }: { item: Pick }) {
  const world = useStore((s) => s.world);
  const pickInstead = useStore((s) => s.pickInstead);
  const t = tf(world);
  const others = useAlternatives(item);
  if (!others.length) return null;
  return (
    <div className="now-options" role="group" aria-label="Also held for this time">
      <span className="label">Or switch to</span>
      {others.map((o) => (
        <button key={o.ref} className="btn small" onClick={() => pickInstead(o.ref)}>
          <span>{o.title}</span>
          <small>
            {t(o.start)}, {o.kind === 'commitment' && o.room ? `${o.room}, ` : ''}
            {placeName(world, o.placeId)}
          </small>
        </button>
      ))}
    </div>
  );
}
