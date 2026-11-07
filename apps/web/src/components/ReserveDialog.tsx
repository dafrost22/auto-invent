import { useEffect, useRef } from 'react';
import { dayLong, placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';

/**
 * Every reservation goes through this dialog: Reserve buttons, the seat-opened toast and the
 * concierge's suggestions all just open it. Focus starts on "Not now", so an accidental Enter
 * or tap never reserves; Escape and the backdrop dismiss it.
 */
export function ReserveDialog() {
  const id = useStore((s) => s.confirmReserve);
  const reserving = useStore((s) => s.reserving);
  const catalog = useStore((s) => s.catalog);
  const world = useStore((s) => s.world);
  const schedule = useStore((s) => s.schedule);
  const held = useStore((s) => s.request?.reserved);
  const demo = useStore((s) => s.status?.mode === 'demo');
  const confirm = useStore((s) => s.confirmReservation);
  const dismiss = useStore((s) => s.dismissReserve);
  const notNow = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!id) return;
    const before = document.activeElement as HTMLElement | null;
    notNow.current?.focus();
    // Capture on window, so the sheet underneath doesn't also close on the same Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        dismiss();
      } else if (e.key === 'Tab') {
        // Keep focus inside the dialog: there are only two buttons.
        const order = [notNow.current, yes.current].filter((b): b is HTMLButtonElement => !!b && !b.disabled);
        const i = order.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      before?.focus?.();
    };
  }, [id, dismiss]);

  if (!id) return null;
  const s = catalog?.byId.get(id);
  const t = tf(world);
  const reserved = new Set([...(schedule?.reserved ?? []), ...(held ?? [])]);
  const already = reserved.has(id);
  const clashes = s
    ? [...reserved]
        .filter((r) => r !== id)
        .map((r) => catalog?.byId.get(r))
        .filter((r): r is NonNullable<typeof r> => !!r && r.start < s.end && s.start < r.end)
    : [];

  return (
    <div className="confirm-scrim" onClick={() => dismiss()}>
      <div
        className="confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="reserve-title"
        aria-describedby="reserve-what reserve-rules"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="reserve-title">{already ? 'You already hold this seat' : 'Reserve a seat?'}</h2>

        <div className="confirm-ticket" id="reserve-what">
          <b>{s?.title ?? id}</b>
          {s && (
            <>
              <span>
                {dayLong(s.date)}, {t(s.start)}–{t(s.end)}
              </span>
              <span>
                {placeName(world, s.venueId)}
                {s.room ? `, ${s.room}` : ''}
              </span>
              <span className="muted">
                {s.code}, {s.type}
                {s.levelLabel ? `, ${s.levelLabel}` : ''}
              </span>
            </>
          )}
        </div>

        {clashes.length > 0 && (
          <p className="confirm-warn">
            It overlaps {clashes.map((c) => `“${c.title}” (${t(c.start)})`).join(' and ')}, which you’ve reserved. re:Invent won’t hold two seats at once,
            so this request will be refused.
          </p>
        )}
        <p id="reserve-rules" className="confirm-note">
          Your seat is held until 10 minutes before the start; after that it goes to the walk-up line. auto:Invent reserves only when you confirm
          here.{demo ? ' Demo mode: the reservation is simulated.' : ''}
        </p>

        <div className="confirm-actions">
          <button ref={notNow} type="button" className="btn quiet" onClick={() => dismiss()} disabled={reserving}>
            {already ? 'Close' : 'Not now'}
          </button>
          {!already && (
            <button ref={yes} type="button" className="btn primary" onClick={() => void confirm()} disabled={reserving} aria-busy={reserving}>
              {reserving ? 'Reserving…' : 'Reserve seat'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
