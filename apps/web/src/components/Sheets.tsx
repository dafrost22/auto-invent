import { useEffect, useRef, useState } from 'react';
import { seatHold } from '@auto-invent/core';
import { Armchair, Star, X, Eye, EyeOff } from 'lucide-react';
import { dayLong, placeName, tf } from '../lib/format';
import { newNotes } from '../lib/notes';
import { useStore } from '../lib/store';

function Sheet({ label, onClose, children, className }: { label: string; onClose: () => void; children: React.ReactNode; className?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="scrim" onClick={onClose}>
      <aside className={className ? `sheet ${className}` : 'sheet'} role="dialog" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {children}
      </aside>
    </div>
  );
}

/** Every plan change is shown as a diff before it's applied. */
export function PendingSheet() {
  const pending = useStore((s) => s.pending);
  const catalog = useStore((s) => s.catalog);
  const apply = useStore((s) => s.applyPending);
  const discard = useStore((s) => s.discardPending);
  const world = useStore((s) => s.world);
  const current = useStore((s) => s.week);
  const t = tf(world);
  if (!pending) return null;
  const line = (id: string) => {
    const s = catalog?.byId.get(id);
    return s ? `${s.title} (${new Date(s.start).toLocaleDateString('en-US', { weekday: 'short', timeZone: world.tz })} ${t(s.start)}, ${placeName(world, s.venueId)})` : id;
  };
  const { added, kept } = pending.diff;
  // A session set aside for a clashing pick leaves the plan but not the attendee's hands.
  const aside = new Set(pending.request?.sidelined ?? []);
  const setAside = pending.diff.dropped.filter((id) => aside.has(id));
  const dropped = pending.diff.dropped.filter((id) => !aside.has(id));
  const reserved = useStore.getState().request?.reserved ?? [];
  // Only what this change newly causes: notes already on the plan aren't repeated here.
  const notes = newNotes(current, pending.week);
  return (
    <Sheet label="Proposed change" onClose={discard}>
      <header>
        <h2>{pending.title}</h2>
      </header>
      {pending.detail && <p className="muted">{pending.detail}</p>}
      <div className="diff">
        {added.length === 0 && dropped.length === 0 && setAside.length === 0 && <p>No sessions change. Travel and timing are updated.</p>}
        {setAside.length > 0 && (
          <div>
            <h3>Sets aside {setAside.length}</h3>
            <ul className="aside">
              {setAside.map((id) => (
                <li key={id}>
                  {line(id)}
                  <small className="muted"> {reserved.includes(id) ? 'Your seat stays reserved.' : 'It stays a favorite.'}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {added.length > 0 && (
          <div>
            <h3>Adds {added.length}</h3>
            <ul className="added">
              {added.map((id) => (
                <li key={id}>{line(id)}</li>
              ))}
            </ul>
          </div>
        )}
        {dropped.length > 0 && (
          <div>
            <h3>Drops {dropped.length}</h3>
            <ul className="dropped">
              {dropped.map((id) => (
                <li key={id}>{line(id)}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="muted">Keeps {kept.length} sessions as they are.</p>
        {notes.slice(0, 4).map((w) => (
          <p key={w} className="badge" style={{ whiteSpace: 'normal' }}>
            {w}
          </p>
        ))}
      </div>
      <div className="row">
        <button className="btn primary" onClick={apply}>
          Apply change
        </button>
        <button className="btn" onClick={discard}>
          Keep my plan
        </button>
      </div>
    </Sheet>
  );
}

export function SessionSheet() {
  const s = useStore();
  const id = s.selected;
  if (!id) return null;
  const session = s.catalog?.byId.get(id);
  if (!session) return null;
  const t = tf(s.world);
  const sc = s.scores.get(id);
  const inPlan = s.week?.days.some((d) => d.items.some((i) => i.kind === 'session' && i.sessionId === id));
  const anchor = s.request?.anchors.includes(id);
  const watched = s.watched.includes(id);
  const reserved = s.schedule?.reserved.includes(id) || s.request?.reserved.includes(id);
  const close = () => s.select(null);
  return (
    <Sheet label={session.title} onClose={close}>
      <header>
        <h2>{session.title}</h2>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <X size={18} />
        </button>
      </header>
      <div className="meta" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem 1rem', fontSize: 'var(--t-s)' }}>
        <b>
          {dayLong(session.date)}, {t(session.start)}–{t(session.end)}
        </b>
        <span>
          {placeName(s.world, session.venueId)}
          {session.room ? `, ${session.room}` : ''}
        </span>
        <span className="muted">
          {session.code}, {session.type}, {session.levelLabel}
        </span>
      </div>
      <div className="row">
        {sc && (
          <span className="chip">
            <span className={`tier ${sc.tier}`} />
            {sc.tier === 'must' ? 'Must' : sc.tier === 'want' ? 'Want' : sc.tier === 'nice' ? 'Nice to have' : 'Not for you'} ({Math.round(sc.score * 100)}% match)
          </span>
        )}
        {session.format && !session.format.recorded && <span className="chip">Usually not recorded</span>}
        {session.seat && <span className="chip">Seats: {session.seat === 'walkUp' ? 'walk-up' : session.seat.replace('veryLimited', 'very limited')}</span>}
        {session.restricted && <span className="chip">{session.experiences.join(', ')} only</span>}
      </div>
      {sc?.reasons.length ? <p>{sc.reasons.join('. ')}.</p> : null}
      <p className="abstract">{session.abstract}</p>
      {session.speakers.length > 0 && <p className="muted">Speakers: {session.speakers.join('; ')}</p>}
      <div className="tags">
        {[...session.tags.services, ...session.tags.topics, ...session.tags.areasOfInterest].map((x) => (
          <span key={x} className="chip">
            {x}
          </span>
        ))}
      </div>
      <div className="row">
        <button className={`btn ${anchor ? 'sodium' : ''}`} onClick={() => s.toggleAnchor(id)} aria-pressed={anchor}>
          <Star size={15} /> {anchor ? 'Must-see' : 'Make it a must-see'}
        </button>
        {!reserved && session.reservable && session.seat !== 'walkUp' && (
          <button className="btn primary" onClick={() => void s.reserve(id)}>
            Reserve a seat
          </button>
        )}
        {reserved && <span className="badge reserved">Reserved</span>}
        <button
          className="btn quiet"
          onClick={() => {
            const next = watched ? s.watched.filter((w) => w !== id) : [...s.watched, id];
            useStore.setState({ watched: next });
            void s.backend?.watch(next);
            s.toast(watched ? 'Stopped watching seats' : 'Watching seats. You’ll get a Reserve button when one opens.', 'info');
          }}
        >
          {watched ? <EyeOff size={15} /> : <Eye size={15} />} {watched ? 'Stop watching seats' : 'Watch for a seat'}
        </button>
        {inPlan && (
          <button
            className="btn quiet"
            onClick={() => {
              close();
              s.proposeRequest(`Remove “${session.title}”`, { banned: [...(s.request?.banned ?? []), id], anchors: (s.request?.anchors ?? []).filter((a) => a !== id) });
            }}
          >
            Remove from plan
          </button>
        )}
      </div>
      {reserved && session.start > s.now() && (
        <p className="seat-hold">
          <Armchair size={14} aria-hidden />
          <span>
            Be seated by <b>{tf(s.world)(seatHold(s.world, session.start).arriveBy)}</b>. Empty reserved seats go to walk-ups at {tf(s.world)(seatHold(s.world, session.start).releasedAt)}.
          </span>
        </p>
      )}
      {anchor && <p className="muted">Must-sees are placed first. If this one clashes, auto:Invent tries its other times before asking you.</p>}
      <label className="field">
        <span>Your notes</span>
        <textarea className="input" style={{ minHeight: '6rem' }} value={s.notes[id] ?? ''} onChange={(e) => s.setNote(id, e.target.value)} placeholder="Takeaways, links, people to follow up with" />
      </label>
    </Sheet>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  const busy = useStore((s) => s.busy);
  return (
    <>
      {busy && (
        <div className="busy" role="status">
          {busy}
        </div>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <p>{t.text}</p>
            {t.action && (
              <button
                className="btn small"
                onClick={() => {
                  t.action!.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss" style={{ color: 'inherit' }}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

/** The conversation with the Strands concierge. Proposals open as reviewable diffs. */
export function ChatSheet() {
  const s = useStore();
  const [text, setText] = useState('');
  const [clearing, setClearing] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: Chrome's scroll methods now return a Promise, and an effect may only return a cleanup function.
  useEffect(() => {
    void end.current?.scrollIntoView({ block: 'end' });
  }, [s.chat.length, s.chatOpen, s.busy]);
  if (!s.chatOpen) return null;
  return (
    // Three rows: the title, the messages (the only part that scrolls) and the message box,
    // which stays in view however long the conversation gets.
    <Sheet className="chat-sheet" label="Conversation with auto:Invent" onClose={() => s.openChat(false)}>
      <header>
        <h2>Ask auto:Invent</h2>
        {s.chat.length > 0 && !clearing && (
          <button className="btn small quiet" onClick={() => setClearing(true)} disabled={!!s.busy}>
            Clear
          </button>
        )}
        <button className="icon-btn" onClick={() => s.openChat(false)} aria-label="Close">
          <X size={18} />
        </button>
        {clearing && (
          <div className="clear-confirm" role="alertdialog" aria-label="Clear the conversation">
            <p>
              Clear this conversation? Suggestions you haven’t applied go with it. Your plan, and what auto:Invent remembers about you, stay as they are.
            </p>
            <div className="row" style={{ gap: '0.4rem' }}>
              <button
                className="btn small primary"
                autoFocus
                onClick={() => {
                  setClearing(false);
                  void s.clearChat();
                }}
              >
                Clear conversation
              </button>
              <button className="btn small" onClick={() => setClearing(false)}>
                Keep it
              </button>
            </div>
          </div>
        )}
      </header>
      <div className="chat">
        <p className="muted intro">
          Runs on the Strands Agents SDK with Claude on Bedrock in your AWS account, and works with your official re:Invent schedule through the Events
          MCP server. It asks before changing anything, never reserves for you, and remembers your preferences on this computer (see Settings).
        </p>
        {s.chat.length === 0 && (
          <p className="muted">
            Try “I have a customer dinner at Wynn at 7 on Tuesday”, “what should I do now?” or “I’d rather not walk after dark”.
          </p>
        )}
        {s.chat.map((m, k) => (
          <div key={k} className={`msg ${m.role}`}>
            <p>{m.text}</p>
            {m.proposals?.map((p, j) =>
              // Worked out against a plan that has since changed: applying it would undo what came after.
              (s.week?.generatedAt ?? 0) >= p.week.generatedAt ? (
                <div key={j} className="review stale">
                  <span className="k">No longer current</span>
                  <span className="t">{p.title}</span>
                  <small>Your plan has changed since this was suggested. Ask again if you still want it.</small>
                </div>
              ) : (
                <button key={j} className="review" onClick={() => s.review(p)}>
                  <span className="k">Review change</span>
                  <span className="t">{p.title}</span>
                </button>
              ),
            )}
            {m.approvals?.map((a) => (
              <div key={a.id} className="approval" role="group" aria-label="Approve a change to your re:Invent schedule">
                <p>{a.summary}?</p>
                {a.decided === undefined ? (
                  <div className="row" style={{ gap: '0.4rem' }}>
                    <button className="btn small primary" onClick={() => void s.decide(a.id, true)}>
                      Approve
                    </button>
                    <button className="btn small" onClick={() => void s.decide(a.id, false)}>
                      Decline
                    </button>
                  </div>
                ) : (
                  <small className="muted">{a.decided ? 'Approved' : 'Declined'}</small>
                )}
              </div>
            ))}
            {m.reservations?.map((id) => (
              <button key={id} className="btn small sodium" onClick={() => void s.reserve(id)}>
                Reserve “{s.catalog?.byId.get(id)?.title ?? id}”
              </button>
            ))}
            {m.tools && m.tools.length > 0 && <small className="muted">Used {m.tools.join(', ')}</small>}
          </div>
        ))}
        {s.busy && (
          <div className="msg agent thinking" role="status">
            {s.busy}
          </div>
        )}
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void s.askAgent(text.trim());
          setText('');
        }}
      >
        <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask or tell auto:Invent something" aria-label="Message" />
        <button className="btn primary" type="submit" disabled={!!s.busy}>
          Send
        </button>
      </form>
    </Sheet>
  );
}
