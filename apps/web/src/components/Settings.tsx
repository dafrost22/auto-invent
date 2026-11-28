import { useEffect, useMemo, useState } from 'react';
import { buildIcs, exportPlanFile, findMeetups, teamCoverage, PlanContext, type PlanFile, type SessionItem } from '@auto-invent/core';
import { dayShort, miles, placeName, tf } from '../lib/format';
import { useStore } from '../lib/store';
import type { McpStatus, MemoryItem } from '../lib/backend';
import { baseLogistics } from '../lib/world';

function download(name: string, body: string | Blob, type = 'text/plain') {
  const url = URL.createObjectURL(typeof body === 'string' ? new Blob([body], { type }) : body);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const SOURCE_LABEL: Record<string, string> = {
  official: 'Official',
  'prior-year': 'Prior year',
  assumption: 'Estimate',
  osm: 'OpenStreetMap',
  computed: 'Computed',
};

export function Settings() {
  const s = useStore();
  const demo = s.status?.mode !== 'real';
  const [opts, setOpts] = useState({ favorites: true, includeTravel: true, includeCommitments: true, includeMeals: false, includeBackups: false });
  const o = s.overrides;
  const set = (patch: Partial<typeof o>) => s.setOverrides({ ...o, ...patch });

  return (
    <div className="settings">
      <section style={{ borderTop: 0, paddingTop: 0 }}>
        <h2>Your re:Invent schedule</h2>
        <p className="lede">
          Write your plan to your official re:Invent schedule, so it shows up in the re:Invent app on your phone: sessions as favorites, and travel and
          commitments as personal time with leave-by times. Writing only adds: it never removes a favorite. If one auto:Invent added is no longer
          in your plan, you’re asked about it, session by session. Its own travel and event blocks are replaced when your plan changes.
        </p>
        {!demo && (
          <p>
            Signed in as <b>{s.status?.auth.email ?? 'your Builder ID'}</b>.{' '}
            <button
              className="btn small quiet"
              onClick={async () => {
                const r = await s.backend?.logout();
                s.toast('Signed out of auto:Invent.', 'ok', r ? { label: 'Also sign out of Builder ID', run: () => (window.location.href = r.builderIdLogoutUrl) } : undefined);
                setTimeout(() => window.location.reload(), 4000);
              }}
            >
              Sign out
            </button>
          </p>
        )}
        <div className="row">
          <label className="row" style={{ gap: '0.4rem' }} title="Favorite the sessions in your plan. Untick to write travel and events only.">
            <input type="checkbox" checked={opts.favorites} onChange={(e) => setOpts({ ...opts, favorites: e.target.checked })} /> Sessions as favorites
          </label>
          <label className="row" style={{ gap: '0.4rem' }}>
            <input type="checkbox" checked={opts.includeTravel} onChange={(e) => setOpts({ ...opts, includeTravel: e.target.checked })} /> Travel legs
          </label>
          <label className="row" style={{ gap: '0.4rem' }} title="Your meetings and events. Other options you hold for the same time are written too, each marked “Option:”.">
            <input type="checkbox" checked={opts.includeCommitments} onChange={(e) => setOpts({ ...opts, includeCommitments: e.target.checked })} /> Meetings and events
          </label>
          <label className="row" style={{ gap: '0.4rem' }}>
            <input type="checkbox" checked={opts.includeMeals} onChange={(e) => setOpts({ ...opts, includeMeals: e.target.checked })} /> Meals
          </label>
          <label className="row" style={{ gap: '0.4rem' }} title="Keep each slot's Plan B sessions as favorites, so you can find them in the re:Invent app">
            <input type="checkbox" checked={opts.favorites && opts.includeBackups} disabled={!opts.favorites} onChange={(e) => setOpts({ ...opts, includeBackups: e.target.checked })} /> Plan B sessions
          </label>
        </div>
        <div className="row">
          <button className="btn primary" disabled={!s.week} onClick={() => void s.sync(opts)}>
            {demo ? 'Preview writing to my schedule' : 'Write plan to my re:Invent schedule'}
          </button>
          <button
            className="btn"
            disabled={!s.week || !s.catalog}
            onClick={() => download(demo ? 'auto-invent-demo.ics' : 'auto-invent.ics', buildIcs(s.week!, s.catalog!, s.world, { demo }), 'text/calendar')}
          >
            Export calendar (.ics)
          </button>
        </div>
        {s.staleFavorites.length > 0 && (
          <p className="stale-favorites">
            {s.staleFavorites.length === 1 ? '1 favorite auto:Invent added is' : `${s.staleFavorites.length} favorites auto:Invent added are`} no longer in
            your plan. Nothing was removed.{' '}
            <button className="btn small" onClick={() => s.reviewFavorites(true)}>
              Review
            </button>
          </p>
        )}
        <p className="muted" style={{ fontSize: 'var(--t-s)' }}>
          Writing your plan never removes a favorite, and never reserves or cancels anything. Reservations are never made for you: use Reserve on a session, or the Reserve button when
          a watched seat opens, and confirm it.
        </p>
      </section>

      <EventsServer />

      <Memory />

      <Logistics set={set} />

      <Team />

      <section>
        <h2>AI planning</h2>
        <p className="muted" style={{ fontSize: 'var(--t-s)' }}>Agent harness: {s.status?.agent?.harness ?? 'Strands Agents SDK'}.</p>
        <p className="lede">
          {s.status?.llm.available
            ? `On: Claude on Amazon Bedrock (${s.status.llm.model}), using your own AWS credentials. It reads your background, reranks your top sessions and explains them.`
            : `Off: ${s.status?.llm.reason ?? 'not available'}. Planning still works with tag matching.`}
        </p>
        {s.status?.llm.available && (
          <button className="btn" onClick={() => void s.rerank()}>
            Rerank with Claude
          </button>
        )}
      </section>

      <section>
        <h2>Map and language</h2>
        <label className="field" style={{ maxWidth: '30rem' }}>
          <span>Amazon Location Service API key</span>
          <input className="input" type="password" value={o.locationKey ?? ''} onChange={(e) => set({ locationKey: e.target.value || undefined })} placeholder="Optional: from your own AWS account" />
          <small>With a key, the basemap is Amazon Location’s Standard style with transit lines. Without one, it uses OpenFreeMap.</small>
        </label>
        {s.event?.supportedLanguageCodes && s.event.supportedLanguageCodes.length > 1 && (
          <label className="field" style={{ maxWidth: '20rem' }}>
            <span>Catalog language</span>
            <select className="input" onChange={(e) => void s.backend?.catalog({ locale: e.target.value }).then(() => s.toast('Catalog language updated. Reload to apply.', 'ok'))}>
              {s.event.supportedLanguageCodes.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </label>
        )}
        <div className="row">
          Theme:
          {(['system', 'light', 'dark'] as const).map((t) => (
            <button
              key={t}
              className="chip"
              onClick={() => {
                if (t === 'system') delete document.documentElement.dataset.theme;
                else document.documentElement.dataset.theme = t;
                try {
                  localStorage.setItem('auto-invent:theme', t);
                } catch {
                  /* ignore */
                }
              }}
            >
              {t[0]!.toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>Start over</h2>
        <p className="lede">Clears your profile and plan on this device. Your official re:Invent schedule isn’t touched.</p>
        <button className="btn quiet" onClick={() => void s.reset()}>
          Start over
        </button>
      </section>
    </div>
  );
}

function Logistics({ set }: { set: (patch: Record<string, unknown>) => void }) {
  const s = useStore();
  const o = s.overrides;
  const L = s.world.logistics;
  const lunch = baseLogistics.meals.find((m) => m.meal === 'lunch')!;
  const breakfast = baseLogistics.meals.find((m) => m.meal === 'breakfast')!;
  const rows = [
    ['Shuttles between venues', 'Run continuously while sessions are on, plus re:Play. No shuttles to rooms-only hotels.', L.shuttle.provenance.source],
    ['Shuttle hours and frequency', `${[...L.shuttle.windows, ...L.shuttle.replayWindows].map((w) => `${new Date(`${w.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${w.start}–${w.end}${w.stops ? ' (limited)' : ''}`).join(', ')}; every ~${L.shuttle.headwayMin} min`, L.shuttle.windows[0]?.provenance.source ?? 'assumption'],
    ['Monorail', 'Free with your badge. Mon to 12am, Tue–Thu to 2am, Fri–Sun to 3am.', L.monorail.provenance.source],
    ['Breakfast', `${L.meals.find((m) => m.meal === 'breakfast')?.start}–${L.meals.find((m) => m.meal === 'breakfast')?.end} at every session venue`, L.meals.find((m) => m.meal === 'breakfast')?.provenance.source],
    ['Lunch', `${L.meals.find((m) => m.meal === 'lunch')?.start}–${L.meals.find((m) => m.meal === 'lunch')?.end} at every session venue, boxed lunches available`, L.meals.find((m) => m.meal === 'lunch')?.provenance.source],
    ['Indoor walks', L.indoorConnectors.map((c) => `${placeName(s.world, c.from)} to ${placeName(s.world, c.to)} ~${c.minutes} min`).join('; '), 'prior-year'],
  ];
  return (
    <section>
      <h2>Logistics</h2>
      <p className="lede">
        What auto:Invent assumes about getting around. Anything that isn’t official yet is marked, and you can override it here until AWS publishes 2026 details.
      </p>
      <table>
        <thead>
          <tr>
            <th>What</th>
            <th>Current value</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b, src]) => (
            <tr key={a}>
              <td>{a}</td>
              <td>{b}</td>
              <td>
                <span className={`badge ${src === 'official' ? 'reserved' : ''}`}>{SOURCE_LABEL[src ?? 'assumption'] ?? src}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid2">
        <div className="field">
          <span>Lunch window</span>
          <div className="row">
            <input className="input" type="time" style={{ width: 'auto' }} value={o.lunchStart ?? lunch.start} onChange={(e) => set({ lunchStart: e.target.value })} />
            to
            <input className="input" type="time" style={{ width: 'auto' }} value={o.lunchEnd ?? lunch.end} onChange={(e) => set({ lunchEnd: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <span>Breakfast window</span>
          <div className="row">
            <input className="input" type="time" style={{ width: 'auto' }} value={o.breakfastStart ?? breakfast.start} onChange={(e) => set({ breakfastStart: e.target.value })} />
            to
            <input className="input" type="time" style={{ width: 'auto' }} value={o.breakfastEnd ?? breakfast.end} onChange={(e) => set({ breakfastEnd: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <span>Shuttle hours (Mon–Thu)</span>
          <div className="row">
            <input className="input" type="time" style={{ width: 'auto' }} value={o.shuttleStart ?? baseLogistics.shuttle.windows[0]!.start} onChange={(e) => set({ shuttleStart: e.target.value })} />
            to
            <input className="input" type="time" style={{ width: 'auto' }} value={o.shuttleEnd ?? baseLogistics.shuttle.windows[0]!.end} onChange={(e) => set({ shuttleEnd: e.target.value })} />
          </div>
        </div>
        <label className="field">
          <span>Minutes between shuttles: {o.shuttleHeadwayMin ?? baseLogistics.shuttle.headwayMin}</span>
          <input type="range" min={3} max={30} value={o.shuttleHeadwayMin ?? baseLogistics.shuttle.headwayMin} onChange={(e) => set({ shuttleHeadwayMin: Number(e.target.value) })} />
        </label>
      </div>
      <button className="btn small quiet" style={{ justifySelf: 'start' }} onClick={() => s.setOverrides(o.locationKey ? { locationKey: o.locationKey } : {})}>
        Reset to defaults
      </button>
    </section>
  );
}

function Team() {
  const s = useStore();
  const [files, setFiles] = useState<PlanFile[]>([]);
  const t = tf(s.world);
  const mine = useMemo(() => (s.week && s.event ? exportPlanFile(s.week, 'Me', s.event.eventId) : null), [s.week, s.event]);
  const ctx = useMemo(() => (s.catalog && s.request ? new PlanContext(s.world, s.catalog, s.scores, s.request) : null), [s.world, s.catalog, s.scores, s.request]);
  const coverage = useMemo(() => (ctx && mine && files.length ? teamCoverage(ctx, [mine, ...files]) : null), [ctx, mine, files]);
  const meetups = useMemo(() => (ctx && mine && files[0] ? findMeetups(ctx, mine, files[0]) : []), [ctx, mine, files]);
  const title = (id: string) => s.catalog?.byId.get(id)?.title ?? id;

  return (
    <section>
      <h2>Team, sharing and recap</h2>
      <p className="lede">
        Swap plan files with colleagues to split sessions between you and find time to meet. Plan files hold only session ids, times and places, never catalog
        text.
      </p>
      <div className="row">
        <button className="btn" disabled={!mine} onClick={() => download('my-auto-invent-plan.json', JSON.stringify(mine, null, 2), 'application/json')}>
          Export my plan file
        </button>
        <label className="btn quiet">
          Import colleagues’ plan files
          <input
            type="file"
            accept="application/json"
            multiple
            hidden
            onChange={async (e) => {
              const parsed: PlanFile[] = [];
              for (const f of Array.from(e.target.files ?? [])) {
                try {
                  const j = JSON.parse(await f.text()) as PlanFile;
                  if (j.format === 'auto-invent-plan@1') parsed.push({ ...j, name: j.name === 'Me' ? f.name.replace(/\.json$/, '') : j.name });
                } catch {
                  s.toast(`${f.name} isn’t an auto:Invent plan file.`, 'error');
                }
              }
              setFiles(parsed);
            }}
          />
        </label>
        <button className="btn quiet" disabled={!s.week} onClick={() => void shareCard()}>
          Download my week card
        </button>
        <button className="btn quiet" disabled={!s.week} onClick={() => download('my-reinvent-recap.md', recap(), 'text/markdown')}>
          Draft my recap post
        </button>
      </div>
      {coverage && (
        <div className="diff">
          <h3>
            Your team covers {coverage.covered.length} sessions; {coverage.duplicates.length} are doubled up
          </h3>
          <ul>
            {coverage.duplicates.slice(0, 8).map((d) => (
              <li key={d.sessionId}>
                <b>{title(d.sessionId)}</b>: {d.members.join(', ')}
                {d.suggestion ? `. ${d.suggestion.member} could take “${title(d.suggestion.swapTo)}” instead (${d.suggestion.reason.toLowerCase()}).` : '.'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {meetups.length > 0 && (
        <div className="diff">
          <h3>Times you and {files[0]!.name} are both free and close</h3>
          <ul>
            {meetups.slice(0, 5).map((m) => (
              <li key={`${m.date}${m.start}`}>
                {dayShort(m.date)} {t(m.start)}–{t(m.end)} at {placeName(s.world, m.placeId)} ({m.minutesA} min for you, {m.minutesB} for them)
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );

  function recap(): string {
    const demo = s.status?.mode !== 'real';
    const sessions = s.week!.days.flatMap((d) => d.items.filter((i): i is SessionItem => i.kind === 'session'));
    const attended = sessions.filter((i) => s.checks[i.sessionId] !== 'skipped');
    const lines = [
      `# My re:Invent 2026 recap`,
      '',
      demo ? '> Demo mode: dummy data, not the real re:Invent 2026 catalog.\n' : '',
      `${attended.length} sessions, about ${miles(s.week!.totals.walkKm)} on foot (~${s.week!.totals.steps.toLocaleString()} steps), planned with auto:Invent.`,
      '',
      ...attended.flatMap((i) => {
        const x = s.catalog!.byId.get(i.sessionId);
        const note = s.notes[i.sessionId];
        return [`## ${x?.title ?? i.sessionId} (${x?.code ?? ''})`, '', note ? note : '_Notes to add._', ''];
      }),
      '## Watch later',
      '',
      ...s.week!.watchLater.slice(0, 10).map((id) => `- ${title(id)}`),
    ];
    return lines.join('\n');
  }

  async function shareCard() {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 630;
    const g = c.getContext('2d')!;
    await document.fonts.ready;
    g.fillStyle = '#0b172a';
    g.fillRect(0, 0, 1200, 630);
    g.fillStyle = '#ffb81c';
    g.beginPath();
    g.arc(90, 110, 14, 0, Math.PI * 2);
    g.arc(90, 160, 14, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#e9eef5';
    g.font = '300 44px "Overpass Variable", sans-serif';
    g.fillText('My re:Invent 2026, planned with auto:Invent', 130, 152);
    const w = s.week!;
    const stats: Array<[string, string]> = [
      [String(w.totals.sessions), 'sessions'],
      [miles(w.totals.walkKm).replace(' mi', ''), 'miles on foot'],
      [w.totals.steps.toLocaleString(), 'steps'],
    ];
    stats.forEach(([big, small], i) => {
      g.fillStyle = '#ffb81c';
      g.font = '850 120px "Overpass Variable", sans-serif';
      g.fillText(big, 80 + i * 370, 380);
      g.fillStyle = '#c3cddb';
      g.font = '600 32px "Overpass Variable", sans-serif';
      g.fillText(small, 84 + i * 370, 430);
    });
    const topics = new Map<string, number>();
    for (const d of w.days) for (const i of d.items) if (i.kind === 'session') for (const tp of s.catalog!.byId.get(i.sessionId)?.tags.areasOfInterest ?? []) topics.set(tp, (topics.get(tp) ?? 0) + 1);
    g.fillStyle = '#e9eef5';
    g.font = '600 30px "Overpass Variable", sans-serif';
    g.fillText(`Mostly: ${[...topics.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join(', ')}`, 80, 540);
    if (s.status?.mode !== 'real') {
      g.fillStyle = '#ffb81c';
      g.font = '700 24px "Overpass Variable", sans-serif';
      g.fillText('Demo data, not the real catalog', 80, 590);
    }
    c.toBlob((b) => b && download('my-reinvent-week.png', b, 'image/png'));
  }
}

function Memory() {
  const s = useStore();
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [dir, setDir] = useState<string | null>(null);
  const load = () =>
    void s.backend
      ?.memory()
      .then((r) => {
        setItems(r.items);
        setDir(r.dir);
      })
      .catch(() => setItems([]));
  useEffect(load, [s.backend]);
  return (
    <section>
      <h2>What auto:Invent remembers</h2>
      <p className="lede">
        Things it learned about you this week, like preferences you mentioned, sessions you attended or skipped, and changes you made. They help it plan and answer.
        Stored only on {dir ? 'this computer' : 'this browser'}
        {dir ? (
          <>
            , as plain files in <code>{dir}</code>
          </>
        ) : null}
        . Your resume text is never stored.
      </p>
      {items === null && <p className="muted">Loading…</p>}
      {items?.length === 0 && <p className="muted">Nothing yet. Tell auto:Invent a preference, or check off sessions as you go.</p>}
      <div className="memory-list">
        {items?.map((m) => (
          <article key={m.key}>
            <h3>
              {m.topic}
              <button
                className="btn small quiet"
                onClick={async () => {
                  await s.backend?.forget(m.key);
                  load();
                }}
              >
                Forget
              </button>
            </h3>
            <ul>
              {m.facts.slice(-8).map((f, k) => (
                <li key={k}>{f}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
      {items && items.length > 0 && (
        <button
          className="btn quiet"
          style={{ justifySelf: 'start' }}
          onClick={async () => {
            await s.backend?.forget(null);
            useStore.setState({ chat: [] });
            load();
            s.toast('Forgot everything, including the conversation.', 'ok');
          }}
        >
          Forget everything
        </button>
      )}
    </section>
  );
}

function EventsServer() {
  const s = useStore();
  const [st, setSt] = useState<McpStatus | null>(null);
  useEffect(() => {
    void s.backend?.mcpStatus().then(setSt).catch(() => setSt(null));
  }, [s.backend]);
  const t = tf(s.world);
  return (
    <section>
      <h2>re:Invent Events API and MCP server</h2>
      <p className="lede">
        auto:Invent reads and writes your official re:Invent schedule through the Events MCP server first, and uses the REST API when a call can’t go through
        MCP. The concierge uses the same MCP server, and asks you before every change. Every reservation waits for you to confirm it.
      </p>
      {!st && <p className="muted">Loading…</p>}
      {st?.demo && <p className="muted">Demo mode doesn’t connect to the real re:Invent services.</p>}
      {st && !st.demo && (
        <>
          <p>
            {st.connected ? (
              <>
                <b>Connected</b> to the Events MCP server, {st.tools.length} tools available.
              </>
            ) : (
              <>
                <b>Not connected.</b> {st.lastError ?? 'Sign in to connect.'}
              </>
            )}{' '}
            So far: {st.counts.mcp} operations through MCP, {st.counts.rest} through REST.
          </p>
          {st.recent.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Operation</th>
                  <th>Through</th>
                </tr>
              </thead>
              <tbody>
                {st.recent.map((r, k) => (
                  <tr key={k}>
                    <td>{t(r.at)}</td>
                    <td>{r.op}</td>
                    <td>
                      {r.via === 'mcp' ? 'MCP server' : 'REST API'}
                      {r.note ? <span className="muted"> ({r.note})</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
