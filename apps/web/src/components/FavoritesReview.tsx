import { useEffect, useMemo, useRef, useState } from 'react';
import { dayLong, placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';

/**
 * Writing a plan to the official schedule only adds. A favorite auto:Invent added earlier, whose
 * session has since left the plan, stays where it is until the attendee says otherwise here:
 * every session is its own choice, nothing starts ticked, and there is no "remove all". Focus
 * starts on "Keep all", so an accidental Enter or tap never removes anything.
 */
export function FavoritesReview() {
  const open = useStore((s) => s.reviewingFavorites);
  const ids = useStore((s) => s.staleFavorites);
  const busy = useStore((s) => s.removingFavorites);
  const catalog = useStore((s) => s.catalog);
  const world = useStore((s) => s.world);
  const demo = useStore((s) => s.status?.mode === 'demo');
  const review = useStore((s) => s.reviewFavorites);
  const remove = useStore((s) => s.removeFavorites);
  const [chosen, setChosen] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setChosen([]);
    const before = document.activeElement as HTMLElement | null;
    keep.current?.focus();
    // Capture on window, so the sheet underneath doesn't also close on the same Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        review(false);
      } else if (e.key === 'Tab') {
        // Keep focus inside the dialog.
        const order = [...(box.current?.querySelectorAll<HTMLElement>('input, button') ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
        const i = order.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      before?.focus?.();
    };
  }, [open, review]);

  // In the order of the week; a session that has left the catalog is still listed, by its id.
  const rows = useMemo(
    () => ids.map((id) => ({ id, session: catalog?.byId.get(id) })).sort((a, b) => (a.session?.start ?? Infinity) - (b.session?.start ?? Infinity) || a.id.localeCompare(b.id)),
    [ids, catalog],
  );
  if (!open || !rows.length) return null;
  const t = tf(world);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  return (
    <div className="confirm-scrim" onClick={() => review(false)}>
      <div ref={box} className="confirm fav-review" role="dialog" aria-modal="true" aria-labelledby="fav-review-title" aria-describedby="fav-review-note" onClick={(e) => e.stopPropagation()}>
        <h2 id="fav-review-title">{rows.length === 1 ? 'A favorite that’s no longer in your plan' : `${rows.length} favorites no longer in your plan`}</h2>
        <p id="fav-review-note" className="confirm-note">
          auto:Invent added {rows.length === 1 ? 'this' : 'these'} to your re:Invent favorites earlier. Writing your plan never removes a favorite, so{' '}
          {rows.length === 1 ? 'it’s' : 'they’re all'} still there. Tick any you want taken off; the rest stay.
          {demo ? ' Demo mode: this changes only your practice schedule.' : ''}
        </p>
        <ul className="fav-review-list">
          {rows.map(({ id, session: s }) => {
            const on = chosen.includes(id);
            return (
              <li key={id} className={on ? 'going' : undefined}>
                <label>
                  <span className="what">
                    <b>{s?.title ?? id}</b>
                    {s ? (
                      <small>
                        {s.code}, {dayLong(s.date)}, {t(s.start)}–{t(s.end)}, {placeName(world, s.venueId)}
                      </small>
                    ) : (
                      <small>No longer in the catalog</small>
                    )}
                  </span>
                  <span className="verdict">
                    <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(id)} aria-label={`Remove “${s?.title ?? id}” from my favorites`} />
                    {on ? 'Remove' : 'Keep'}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="confirm-actions">
          <button ref={keep} type="button" className="btn quiet" onClick={() => review(false)} disabled={busy}>
            {chosen.length ? 'Keep all' : 'Close'}
          </button>
          <button type="button" className="btn primary" onClick={() => void remove(chosen)} disabled={busy || !chosen.length} aria-busy={busy}>
            {busy ? 'Removing…' : chosen.length ? `Remove ${chosen.length} from my favorites` : 'Nothing ticked'}
          </button>
        </div>
      </div>
    </div>
  );
}
