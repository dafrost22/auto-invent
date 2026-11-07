import { useMemo, useState } from 'react';
import { defaultPlanRequest, emptyProfile, replayCommitment, vocabulary, type Profile } from '@auto-invent/core';
import { Star, X } from 'lucide-react';
import { dayNum, dayShort, placeName, tf } from '../lib/format';
import { EVENT_DAYS, PLAN_DAYS, hasInterests, useStore } from '../lib/store';

export function Setup() {
  const s = useStore();
  const { status, catalog, profile, request, world } = s;

  if (status?.mode === 'real' && !status.auth.signedIn) {
    return (
      <div className="setup">
        <div className="setup-hero">
          <img src="/brand/auto-invent-logo.png" alt="auto:Invent" style={{ height: '2.2rem', width: 'auto', justifySelf: 'start' }} className="brand-img" />
          <h1>Your re:Invent week, planned around the Strip</h1>
          <p>
            Sign in with the AWS Builder ID you registered for re:Invent 2026 with. auto:Invent reads the session catalog and your schedule on this computer; your
            sign-in never leaves it.
          </p>
          <div className="row">
            <a className="btn primary" href="/auth/login">
              Sign in with AWS Builder ID
            </a>
            <span className="muted">Not registered yet? Try the demo with <code>npm run demo</code>.</span>
          </div>
        </div>
      </div>
    );
  }

  if (!catalog) return <div className="setup">{s.error ? <p>{s.error}</p> : <p className="muted">Loading the catalog…</p>}</div>;

  const req = request ?? defaultPlanRequest({ days: EVENT_DAYS.slice(0, 4), hotelId: 'venetian' });

  return (
    <div className="setup">
      <div className="setup-hero">
        <h1>Your re:Invent week, planned around the Strip</h1>
        <p>
          Tell us who you are and what you can’t miss. auto:Invent builds a week that actually works on foot, by shuttle and by monorail, then keeps it working
          when plans change.
        </p>
      </div>

      <Step n={1} done={!!profile} title="Who you are" lede="Paste your resume or describe yourself in a few lines. Only the derived profile is kept, not the text.">
        <WhoYouAre />
      </Step>
      <Step n={2} done={req.anchors.length > 0} title="Sessions you can’t miss" lede="Optional. Must-sees are placed first; if one clashes, we try its repeats before asking you.">
        <MustSees />
      </Step>
      <Step n={3} done={!!request?.hotelId} title="Where you’re staying" lede="Your hotel is where each day starts and ends. Numbers match the official campus map.">
        <HotelPicker value={req.hotelId} onChange={(hotelId) => s.patchRequest({ hotelId })} />
      </Step>
      <Step n={4} done={!!request} title="Your days and pace" lede="Anything you set here can change later from the command bar.">
        <Pace />
      </Step>

      <div className="row" style={{ paddingLeft: '4rem' }}>
        <button
          className="btn primary"
          style={{ fontSize: 'var(--t-m)', padding: '0.8rem 1.4rem 0.7rem' }}
          disabled={!profile || (!hasInterests(profile) && req.anchors.length === 0)}
          onClick={async () => {
            if (!request) s.patchRequest({});
            await s.build();
            s.setView('day');
          }}
        >
          Build my week
        </button>
        {!profile && <span className="muted">Add who you are first.</span>}
        {profile && !hasInterests(profile) && req.anchors.length === 0 && (
          <span className="muted">We couldn’t find any interests in what you wrote. Add a few topics or services above, or pick must-see sessions.</span>
        )}
        {world && status?.catalog?.unmappedVenues?.length ? (
          <span className="muted">Heads up: {status.catalog.unmappedVenues.length} venue names in the catalog aren’t on our campus map yet.</span>
        ) : null}
        <span className="muted">{placeName(world, req.hotelId)}</span>
      </div>
    </div>
  );
}

function Step({ n, title, lede, done, children }: { n: number; title: string; lede: string; done: boolean; children: React.ReactNode }) {
  return (
    <section className={`step ${done ? 'done' : ''}`} aria-labelledby={`step-${n}`}>
      <span className="n" aria-hidden>
        {n}
      </span>
      <div className="step-body">
        <div>
          <h2 id={`step-${n}`}>{title}</h2>
          <p className="lede">{lede}</p>
        </div>
        {children}
      </div>
    </section>
  );
}

function WhoYouAre() {
  const s = useStore();
  const [text, setText] = useState(s.resumeText);
  const demo = s.status?.mode !== 'real';
  return (
    <>
      {demo && s.personas.length > 0 && (
        <>
          <p className="muted" style={{ fontSize: 'var(--t-s)' }}>
            Pick a fictional attendee to try it out, or write your own below.
          </p>
          <div className="personas">
            {s.personas.map((p) => (
              <button
                key={p.id}
                className="persona"
                aria-pressed={s.personaId === p.id}
                onClick={() => {
                  s.usePersona(p);
                  setText(p.resumeText);
                }}
              >
                <b>{p.name}</b>
                <span>{p.headline}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <label className="field">
        <span>Resume or a short description</span>
        <textarea
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Platform engineer at a fintech, moving our services to serverless. I want to go deep on Lambda, Step Functions and event-driven design, and get hands-on with agentic AI. 300–400 level."
        />
        <small>
          {s.status?.llm.available
            ? `Read by Claude on Amazon Bedrock (${s.status.llm.model}) using your own AWS account.`
            : 'Matched against the catalog’s own tags. Run locally with Bedrock access for AI profile reading.'}
        </small>
      </label>
      <div className="row">
        <button className="btn primary" disabled={text.trim().length < 20} onClick={() => void s.profileFromText(text)}>
          Read my background
        </button>
        {s.status?.mode === 'real' && (
          <button
            className="btn quiet"
            title="Reads which AWS services your account uses (Cost Explorer, last 90 days). Stays on this computer."
            onClick={async () => {
              try {
                const services = (await s.backend!.footprint()).map((x) => x.service);
                const p = s.profile ?? emptyProfile();
                const known = new Set(vocabulary(s.catalog!).services);
                const add = services.filter((x) => known.has(x) && !p.services.includes(x));
                s.setProfile({ ...p, services: [...p.services, ...add] });
                s.toast(`Added ${add.length} services from your AWS usage.`, 'ok');
              } catch (err) {
                s.toast((err as Error).message, 'error');
              }
            }}
          >
            Add services from my AWS usage
          </button>
        )}
      </div>
      {s.profile && <ProfileCard profile={s.profile} />}
    </>
  );
}

function ProfileCard({ profile }: { profile: Profile }) {
  const s = useStore();
  const vocab = useMemo(() => (s.catalog ? vocabulary(s.catalog) : null), [s.catalog]);
  const [adding, setAdding] = useState('');
  const remove = (k: 'services' | 'topics' | 'areasOfInterest' | 'roles', v: string) => s.setProfile({ ...profile, [k]: profile[k].filter((x) => x !== v) });
  const all = vocab ? [...vocab.services.map((v) => ['services', v]), ...vocab.areasOfInterest.map((v) => ['areasOfInterest', v]), ...vocab.topics.map((v) => ['topics', v])] : [];
  return (
    <div className="profile-card">
      <p>
        <b>Here’s who we think you are:</b> {profile.summary || 'Adjust the tags below.'}
      </p>
      {(['services', 'areasOfInterest', 'topics', 'roles'] as const).map((k) =>
        profile[k].length ? (
          <div key={k} className="tags" aria-label={k}>
            {profile[k].map((v) => (
              <span className="chip" key={v}>
                {v}
                <button className="icon-btn" style={{ width: '1.1rem', height: '1.1rem' }} aria-label={`Remove ${v}`} onClick={() => remove(k, v)}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null,
      )}
      <div className="row">
        <input
          className="input"
          style={{ maxWidth: '22rem' }}
          list="vocab"
          placeholder="Add an interest, like Amazon Bedrock"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            const hit = all.find(([, v]) => v!.toLowerCase() === adding.toLowerCase());
            if (hit) {
              const k = hit[0] as 'services' | 'areasOfInterest' | 'topics';
              s.setProfile({ ...profile, [k]: [...new Set([...profile[k], hit[1]!])] });
              setAdding('');
            }
          }}
        />
        <datalist id="vocab">
          {all.map(([, v]) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <label className="row" style={{ gap: '0.4rem', fontSize: 'var(--t-s)' }}>
          Deepen
          <input type="range" min={0} max={1} step={0.1} value={profile.explore} onChange={(e) => s.setProfile({ ...profile, explore: Number(e.target.value) })} />
          Explore
        </label>
        <label className="row" style={{ gap: '0.4rem', fontSize: 'var(--t-s)' }}>
          Lectures
          <input type="range" min={0} max={1} step={0.1} value={profile.handsOn} onChange={(e) => s.setProfile({ ...profile, handsOn: Number(e.target.value) })} />
          Hands-on
        </label>
      </div>
      <div className="row" style={{ fontSize: 'var(--t-s)' }}>
        Levels:
        {[100, 200, 300, 400, 500].map((l) => (
          <button
            key={l}
            className="chip"
            aria-pressed={profile.levels.includes(l)}
            onClick={() => s.setProfile({ ...profile, levels: profile.levels.includes(l) ? profile.levels.filter((x) => x !== l) : [...profile.levels, l].sort() })}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function MustSees() {
  const s = useStore();
  const [q, setQ] = useState('');
  const t = tf(s.world);
  const anchors = s.request?.anchors ?? [];
  const results = useMemo(() => {
    const cat = s.catalog;
    if (!cat) return [];
    const needle = q.trim().toLowerCase();
    const list = cat.sessions.filter((x) => !x.allDay && (needle.length < 2 || `${x.title} ${x.code} ${x.speakers.join(' ')} ${x.tags.services.join(' ')}`.toLowerCase().includes(needle)));
    // Show one instance per repeat group.
    const seen = new Set<string>();
    return list
      .sort((a, b) => (s.scores.get(b.id)?.score ?? 0) - (s.scores.get(a.id)?.score ?? 0))
      .filter((x) => (seen.has(x.groupKey) ? false : (seen.add(x.groupKey), true)))
      .slice(0, needle.length < 2 ? 8 : 40);
  }, [q, s.catalog, s.scores]);
  return (
    <>
      <input className="input" placeholder="Search by title, code, speaker or service" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search sessions" />
      {q.length < 2 && s.profile && <p className="muted" style={{ fontSize: 'var(--t-s)' }}>Top matches for you:</p>}
      <ul className="search-results">
        {results.map((x) => {
          const on = anchors.includes(x.id);
          const reps = s.catalog!.groups.get(x.groupKey)?.length ?? 1;
          return (
            <li key={x.id}>
              <div>
                <b>{x.title}</b>
                <div className="sub">
                  {x.code}, {x.type}, {x.levelLabel}. {dayShort(x.date)} {t(x.start)} at {placeName(s.world, x.venueId)}
                  {reps > 1 ? `, runs ${reps} times` : ''}
                </div>
              </div>
              <button className={`btn small ${on ? 'sodium' : ''}`} aria-pressed={on} onClick={() => s.toggleAnchor(x.id)}>
                <Star size={13} /> {on ? 'Must-see' : 'Add'}
              </button>
            </li>
          );
        })}
      </ul>
      {anchors.length > 0 && <p className="muted">{anchors.length} must-see{anchors.length === 1 ? '' : 's'} selected.</p>}
    </>
  );
}

export function HotelPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const world = useStore((s) => s.world);
  const props = [...world.properties].sort((a, b) => (a.officialNumber ?? 99) - (b.officialNumber ?? 99));
  return (
    <div className="strip-picker" role="group" aria-label="Your hotel">
      {props
        .filter((p) => p.role !== 'venue')
        .map((p) => (
          <button key={p.id} aria-pressed={value === p.id} onClick={() => onChange(p.id)}>
            <span className={`num ${p.role === 'hotel' ? 'hotel' : 'venue'}`}>{p.officialNumber}</span>
            {p.name}
          </button>
        ))}
    </div>
  );
}

function Pace() {
  const s = useStore();
  const req = s.request ?? defaultPlanRequest({ days: EVENT_DAYS.slice(0, 4), hotelId: 'venetian' });
  const going = req.commitments.some((c) => c.placeId === 'replay-grounds');
  return (
    <div className="grid2">
      <div className="field">
        <span>Days you’re attending</span>
        <div className="row" style={{ gap: '0.35rem' }}>
          {PLAN_DAYS.map((d) => (
            <button
              key={d}
              className="chip"
              title={d === PLAN_DAYS[0] ? 'Arrival day: badge pickup and kickoff activities, no sessions' : undefined}
              aria-pressed={req.days.includes(d)}
              onClick={() => s.patchRequest({ days: req.days.includes(d) ? req.days.filter((x) => x !== d) : [...req.days, d].sort() })}
            >
              {dayShort(d)} {dayNum(d)}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span>Earliest and latest session</span>
        <div className="row">
          <input className="input" type="time" style={{ width: 'auto' }} value={req.dayStart} onChange={(e) => s.patchRequest({ dayStart: e.target.value })} />
          to
          <input className="input" type="time" style={{ width: 'auto' }} value={req.dayEnd} onChange={(e) => s.patchRequest({ dayEnd: e.target.value })} />
        </div>
      </div>
      <label className="field">
        <span>Sessions per day, at most: {req.maxSessionsPerDay}</span>
        <input type="range" min={2} max={8} value={req.maxSessionsPerDay} onChange={(e) => s.patchRequest({ maxSessionsPerDay: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span>Longest walk you’re happy with: {req.travel.maxWalkMin} min</span>
        <input type="range" min={5} max={35} step={5} value={req.travel.maxWalkMin} onChange={(e) => s.patchRequest({ travel: { ...req.travel, maxWalkMin: Number(e.target.value) } })} />
      </label>
      <label className="field">
        <span>Getting around</span>
        <select className="input" value={req.travel.mobility} onChange={(e) => s.patchRequest({ travel: { ...req.travel, mobility: e.target.value as typeof req.travel.mobility } })}>
          <option value="none">Walking is fine</option>
          <option value="reduced">Keep walking short</option>
          <option value="wheelchair">Wheelchair or mobility device</option>
        </select>
        {req.travel.mobility === 'wheelchair' && <small>We’ll suggest re:Invent’s accessible transportation (request at least an hour ahead).</small>}
      </label>
      <label className="field">
        <span>Keynotes</span>
        <select className="input" value={req.keynotes} onChange={(e) => s.patchRequest({ keynotes: e.target.value as typeof req.keynotes })}>
          <option value="virtual">Stream them from wherever I am</option>
          <option value="in-person">Attend in person at the Venetian</option>
          <option value="skip">Skip them</option>
        </select>
      </label>
      <div className="field">
        <span>Meals and evenings</span>
        <label className="row" style={{ gap: '0.5rem' }}>
          <input type="checkbox" checked={req.lunch} onChange={(e) => s.patchRequest({ lunch: e.target.checked })} /> Keep time for a sit-down lunch
        </label>
        <label className="row" style={{ gap: '0.5rem' }}>
          <input type="checkbox" checked={req.breakfast} onChange={(e) => s.patchRequest({ breakfast: e.target.checked })} /> Breakfast at my first venue
        </label>
        <label className="row" style={{ gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={going}
            onChange={(e) =>
              s.patchRequest({
                commitments: e.target.checked
                  ? [...req.commitments, ...[replayCommitment(s.world)].filter((c) => c !== null)]
                  : req.commitments.filter((c) => c.placeId !== 'replay-grounds'),
              })
            }
          />{' '}
          Going to re:Play on Thursday night (Allegiant Stadium)
        </label>
      </div>
    </div>
  );
}
