import { useEffect } from 'react';
import { CalendarDays, Clock, Map as MapIcon, Route, Settings as Cog } from 'lucide-react';
import { Agenda } from './components/Agenda';
import { CommandBar } from './components/CommandBar';
import { DayLine } from './components/DayLine';
import { MapView } from './components/MapView';
import { NowView } from './components/NowView';
import { Settings } from './components/Settings';
import { Setup } from './components/Setup';
import { FavoritesReview } from './components/FavoritesReview';
import { Lamp, NowStrip } from './components/NowStrip';
import { ReserveDialog } from './components/ReserveDialog';
import { ChatSheet, PendingSheet, SessionSheet, Toasts } from './components/Sheets';
import { WeekView } from './components/WeekView';
import { dayLong, dayNum, dayShort, miles, minutes } from './lib/format';
import { useStore, type View } from './lib/store';
import { useCurrent } from './lib/clock';
import { dayNotes } from './lib/notes';

const NAV: Array<{ view: View; label: string; icon: typeof Clock }> = [
  { view: 'now', label: 'Now', icon: Clock },
  { view: 'day', label: 'Day', icon: Route },
  { view: 'week', label: 'Week', icon: CalendarDays },
  { view: 'map', label: 'Map', icon: MapIcon },
  { view: 'settings', label: 'You', icon: Cog },
];

export function App() {
  const s = useStore();
  useEffect(() => {
    void s.init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    document.getElementById('main')?.scrollTo({ top: 0 });
    // Today's agenda and the week open where you are in the day, not at the top of the morning.
    let frame = 0;
    if (s.view === 'day' || s.view === 'week') {
      frame = requestAnimationFrame(() => {
        document.querySelector('#main [data-now-anchor]')?.scrollIntoView({ block: 'center', inline: 'center' });
      });
    }
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [s.view, s.day]);
  // A tab left open from before the event switches from the preview to the real time.
  useEffect(() => {
    const check = () => useStore.getState().expirePreview();
    const id = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  const demo = s.status && s.status.mode !== 'real';
  const planned = !!s.week && s.view !== 'setup';
  const day = s.week?.days.find((d) => d.date === s.day) ?? s.week?.days[0];
  // "Live" while today is one of the planned days: the Now tab and today's day tab carry the lamp.
  const { today, day: liveDay } = useCurrent();
  const live = planned && !!liveDay;

  return (
    <div className="shell">
      <header className="topbar">
        <button className="brand" style={{ all: 'unset', cursor: 'pointer', height: '1.6rem' }} onClick={() => s.setView(s.week ? 'day' : 'setup')} aria-label="auto:Invent home">
          <img src="/brand/auto-invent-logo.png" alt="auto:Invent" style={{ height: '100%' }} className="brand-img" />
        </button>
        {planned && s.week && (
          <nav className="daytabs" aria-label="Days">
            {s.week.days.map((d) => (
              <button
                key={d.date}
                className={`daytab ${d.date === today ? 'is-today' : ''}`}
                aria-current={d.date === day?.date && (s.view === 'day' || s.view === 'map')}
                aria-label={`${dayLong(d.date)}${d.date === today ? ', today' : ''}`}
                onClick={() => {
                  s.setDay(d.date);
                  if (s.view !== 'map') s.setView('day');
                }}
              >
                <span>{dayShort(d.date)}</span>
                <b>{dayNum(d.date)}</b>
                {d.date === today && <Lamp />}
              </button>
            ))}
          </nav>
        )}
        {planned && (
          <nav className="viewnav" aria-label="Views">
            {NAV.map(({ view, label, icon: Icon }) => (
              <button key={view} aria-current={s.view === view} onClick={() => s.setView(view)}>
                <Icon size={16} aria-hidden /> {label === 'You' ? 'Settings' : label}
                {view === 'now' && live && <Lamp />}
              </button>
            ))}
            <button aria-current={false} onClick={() => s.setView('setup')}>
              Edit profile
            </button>
          </nav>
        )}
      </header>

      {demo ? (
        <div className={`demo-notice ${s.noticeCollapsed ? 'collapsed' : ''}`} role="note">
          <span>Demo mode: dummy data, not the real re:Invent 2026 catalog.</span>
          {!s.noticeCollapsed && <span className="detail" style={{ fontWeight: 500 }}>Sessions, speakers and times are invented. Sign-in and write-back are simulated.</span>}
          <button onClick={() => s.collapseNotice(!s.noticeCollapsed)}>{s.noticeCollapsed ? 'Show details' : 'Make smaller'}</button>
        </div>
      ) : (
        <div />
      )}

      {planned && s.view !== 'now' ? <NowStrip /> : <div />}

      <main className="main" id="main">
        {!s.ready && <p style={{ padding: '2rem' }}>Loading…</p>}
        {s.ready && s.error && s.view !== 'setup' && <p style={{ padding: '2rem' }}>{s.error}</p>}
        {s.ready && (s.view === 'setup' || !s.week) && <Setup />}
        {s.ready && s.week && s.view === 'now' && <NowView />}
        {s.ready && s.week && s.view === 'week' && <WeekView />}
        {s.ready && s.week && s.view === 'map' && day && (
          <div style={{ height: '100%', minHeight: 480 }}>
            <MapView date={day.date} />
          </div>
        )}
        {s.ready && s.week && s.view === 'settings' && <Settings />}
        {s.ready && s.week && s.view === 'day' && day && (
          <div className="day-layout">
            <div className="day-left">
              <div className="day-head">
                <h1>{dayLong(day.date)}</h1>
                <div className="stats">
                  <span>
                    <b>{day.stats.sessions}</b>sessions
                  </span>
                  <span>
                    <b>{miles(day.stats.walkKm)}</b>on foot
                  </span>
                  <span>
                    <b>{day.stats.steps.toLocaleString()}</b>steps
                  </span>
                  <span>
                    <b>{minutes(day.stats.travelMin)}</b>getting around
                  </span>
                </div>
              </div>
              {(() => {
                const notes = dayNotes(s.week, day, s.request, s.catalog, s.world.tz);
                return notes.length ? (
                  <div style={{ padding: '0 1.5rem', display: 'grid', gap: '0.35rem' }}>
                    {notes.slice(0, 3).map((w) => (
                      <p key={w} className="badge" style={{ whiteSpace: 'normal', justifySelf: 'start' }}>
                        {w}
                      </p>
                    ))}
                  </div>
                ) : null;
              })()}
              <DayLine day={day} />
              <Agenda day={day} />
            </div>
            <div className="day-map">
              <MapView date={day.date} compact />
            </div>
          </div>
        )}
      </main>

      {s.week && s.view !== 'setup' ? <CommandBar /> : <div />}

      {s.week && s.view !== 'setup' && (
        <nav className="tabbar" aria-label="Views">
          {NAV.map(({ view, label, icon: Icon }) => (
            <button key={view} aria-current={s.view === view} onClick={() => s.setView(view)}>
              <span className="tab-icon">
                <Icon size={20} aria-hidden />
                {view === 'now' && live && <Lamp />}
              </span>
              {label}
            </button>
          ))}
        </nav>
      )}

      <ChatSheet />
      <PendingSheet />
      <SessionSheet />
      <ReserveDialog />
      <FavoritesReview />
      <Toasts />
    </div>
  );
}
