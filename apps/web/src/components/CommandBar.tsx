import { useState } from 'react';
import { localDate, parseCommand, replayCommitment, zonedToEpoch, type Intent } from '@auto-invent/core';
import { CornerDownLeft, MessageSquare } from 'lucide-react';
import { placeName } from '../lib/format';
import { useStore } from '../lib/store';

const EXAMPLES = ['add dinner at Wynn 7pm Tue', 'I’m running 20 min late', 'find 30 min for a meeting Wed afternoon', 'swap anything under 200-level', 'more hands-on', 'going to re:Play'];

/** Command-shaped agent: each command maps to one intent; changes show as a diff first. */
export function CommandBar() {
  const s = useStore();
  const [text, setText] = useState('');
  const [hint] = useState(() => EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]!);

  const run = async (raw: string) => {
    const { world } = s;
    // With AI available, the Strands concierge handles everything (and remembers); without it,
    // the built-in command parser covers the common commands.
    if (s.status?.agent?.available) return s.askAgent(raw);
    const today = localDate(s.now(), world.tz);
    dispatch(parseCommand(raw, world, s.day ?? today), raw);
  };

  const dispatch = (i: Intent, raw: string) => {
    const { world, request } = s;
    switch (i.intent) {
      case 'add_commitment': {
        const a = i.args;
        const date = a.date ?? s.day;
        if (!a.start) return s.toast('What time? Try “add dinner at Wynn 7pm Tue”.', 'warn');
        if (!a.placeId) return s.toast('Where? Name a venue or hotel, like “at Caesars Palace”.', 'warn');
        const start = zonedToEpoch(date, a.start, world.tz);
        const end = a.end ? zonedToEpoch(date, a.end, world.tz) : start + (a.kind === 'meeting' ? 45 : 90) * 60_000;
        s.addCommitment({ title: a.title, start, end, placeId: a.placeId, kind: a.kind === 'other' ? 'event' : a.kind, ...(a.room ? { room: a.room } : {}) });
        return;
      }
      case 'running_late':
        return s.runningLate(i.args.minutes);
      case 'session_full':
        return s.sessionFull();
      case 'what_now':
        if (i.args.placeId) s.setHere(i.args.placeId);
        return s.setView('now');
      case 'min_level': {
        const low = [...(s.catalog?.sessions ?? [])].filter((x) => x.level !== null && x.level < i.args.level).map((x) => x.id);
        return s.proposeRequest(`Nothing under ${i.args.level}-level`, { banned: [...new Set([...(request?.banned ?? []), ...low])] });
      }
      case 'more_hands_on':
        return s.proposeProfile('More hands-on sessions', { handsOn: 0.95 });
      case 'less_walking':
        return request && s.proposeRequest('Less walking', { travel: { ...request.travel, maxWalkMin: 12 }, hopPenalty: request.hopPenalty * 2.5 });
      case 'avoid':
        return s.profile && s.proposeProfile(`Avoid “${i.args.term}”`, { excludes: [...s.profile.excludes, i.args.term] });
      case 'replay': {
        const replay = replayCommitment(world);
        if (!replay) return;
        const { id: _id, ...commitment } = replay;
        return s.addCommitment(commitment);
      }
      case 'find_slot': {
        const date = i.args.date ?? s.day;
        const [from, to] =
          i.args.part === 'morning' ? ['08:00', '12:00'] : i.args.part === 'afternoon' ? ['12:00', '17:30'] : i.args.part === 'evening' ? ['17:30', '21:00'] : ['08:00', '18:00'];
        s.setDay(date);
        s.findSlot({
          date,
          durationMin: i.args.durationMin,
          from: zonedToEpoch(date, from!, world.tz),
          to: zonedToEpoch(date, to!, world.tz),
          ...(i.args.placeId ? { placeId: i.args.placeId } : {}),
        });
        return;
      }
      default:
        s.toast(`Not sure what to do with “${raw}”. Try: ${EXAMPLES.slice(0, 3).join(', ')}.`, 'warn');
    }
  };

  return (
    <div className="command">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void run(text.trim());
          setText('');
        }}
      >
        <label className="sr-only" htmlFor="cmd">
          Tell auto:Invent what changed
        </label>
        <input id="cmd" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Tell auto:Invent what changed, like “${hint}”`} autoComplete="off" />
        <button className="icon-btn" type="submit" aria-label="Run command">
          <CornerDownLeft size={16} />
        </button>
      </form>
      {s.status?.agent?.available && (
        <button className="icon-btn" aria-label="Open conversation" title="Conversation with auto:Invent" onClick={() => s.openChat(true)}>
          <MessageSquare size={18} />
        </button>
      )}
      <div className="quick">
        <button className="btn small quiet" onClick={() => s.runningLate(15)}>
          I’m 15 min late
        </button>
        <button className="btn small quiet" onClick={() => s.sessionFull()}>
          It’s full
        </button>
        <button className="btn small quiet" onClick={() => s.setView('now')}>
          What now?
        </button>
      </div>
      {s.slots && <SlotsSheet />}
    </div>
  );

  function SlotsSheet() {
    const { world } = s;
    const f = (ms: number) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: world.tz }).format(ms);
    return (
      <div className="scrim" onClick={() => useStore.setState({ slots: null })}>
        <aside className="sheet" onClick={(e) => e.stopPropagation()} aria-label="Meeting slots">
          <header>
            <h2>Best times for your meeting</h2>
            <button className="btn small" onClick={() => useStore.setState({ slots: null })}>
              Close
            </button>
          </header>
          <p className="muted">Ranked by what each window would cost you, including travel. Fixed items are never moved.</p>
          {s.slots!.length === 0 && <p>Nothing fits in that window. Try a different day or a shorter meeting.</p>}
          <ul className="options">
            {s.slots!.map((o) => (
              <li key={o.start}>
                <span className="t">{f(o.start)}</span>
                <div>
                  <b>
                    {f(o.start)}–{f(o.end)} at {placeName(world, o.placeId)}
                  </b>
                  <div className="muted" style={{ fontSize: 'var(--t-s)' }}>
                    {o.explanation}
                  </div>
                </div>
                <button
                  className="btn small primary"
                  onClick={() => {
                    useStore.setState({ slots: null });
                    s.addCommitment({ title: 'Meeting', start: o.start, end: o.end, placeId: o.placeId, kind: 'meeting' });
                  }}
                >
                  Book it
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    );
  }
}
