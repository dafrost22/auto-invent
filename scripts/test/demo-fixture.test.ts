import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildFixture } from '../build-demo-fixture';
import { anonymizeSessions } from '../demo-fixture/anonymize';
import { generateBootstrapSessions } from '../demo-fixture/bootstrap';
import { parseSnapshot, repeatGroups, toJson, validateSessions } from '../demo-fixture/catalog';
import { assertNoLeak, baseCode, findLeaks, jaccard, LeakError, LeakIndex, splitSentences, tokenSet } from '../demo-fixture/guardrail';
import { createRng } from '../demo-fixture/rng';
import { DAY_WINDOWS, toMinutes } from '../demo-fixture/schedule';
import type { Session } from '../demo-fixture/types';
import { LEVELS, TRACK_BY_PREFIX } from '../demo-fixture/vocab';

// ---------------------------------------------------------------------------
// A small, hand-made fake "real" snapshot. Everything here is invented for the test.
// ---------------------------------------------------------------------------

const t = (date: string, time: string, length: string) => ({ date, time, length, timezone: 'America/Los_Angeles' });

const FAKE_REAL: Session[] = [
  {
    sessionId: 'XYZ301-R',
    abbreviation: 'XYZ301-R',
    title: 'Taming thundering herds in payment ledgers with Amazon Kinesis Data Streams',
    abstract:
      'Payments teams at Globex shard their ledgers by merchant to keep hot partitions from melting down. We walk through the replay tooling they built after a holiday outage. Short one.',
    type: 'Breakout session',
    level: '300 – Advanced',
    venue: 'The Venetian',
    room: 'Galileo 1101',
    isAllDaySession: false,
    isReservable: true,
    seatAvailability: 'limited',
    sessionTime: t('2026-12-01', '13:00', '60'),
    speakers: [{ name: 'Hortensia Blackwood' }, { name: 'Ignatius Pemberton-Vale' }],
    topics: ['Analytics', 'Databases'],
    services: ['Amazon Kinesis Data Streams', 'Amazon DynamoDB'],
    roles: ['Data Engineer'],
    areasOfInterest: ['Real-Time Analytics'],
    segments: ['Enterprise'],
    features: ['Lecture-style'],
  },
  {
    sessionId: 'XYZ301-R1',
    abbreviation: 'XYZ301-R1',
    title: 'Taming thundering herds in payment ledgers with Amazon Kinesis Data Streams',
    abstract:
      'Payments teams at Globex shard their ledgers by merchant to keep hot partitions from melting down. We walk through the replay tooling they built after a holiday outage. Short one.',
    type: 'Breakout session',
    level: '300 – Advanced',
    venue: 'Wynn',
    room: 'Borgia 3',
    isAllDaySession: false,
    isReservable: true,
    seatAvailability: 'available',
    sessionTime: t('2026-12-03', '10:00', '60'),
    speakers: [{ name: 'Hortensia Blackwood' }, { name: 'Ignatius Pemberton-Vale' }],
    topics: ['Analytics', 'Databases'],
    services: ['Amazon Kinesis Data Streams', 'Amazon DynamoDB'],
    roles: ['Data Engineer'],
    areasOfInterest: ['Real-Time Analytics'],
    segments: ['Enterprise'],
    features: ['Lecture-style'],
  },
  {
    sessionId: 'QRS202',
    abbreviation: 'QRS202',
    title: 'How Initech rebuilt its claims intake around AI agents',
    abstract:
      'Initech replaced a twelve-step claims form with a conversational agent that files the paperwork itself. Hear what broke in the first month, and how the adjusters learned to trust it.',
    type: 'Breakout session',
    level: '200 – Intermediate',
    venue: 'MGM Grand',
    room: 'Premier 118',
    isReservable: true,
    seatAvailability: 'veryLimited',
    sessionTime: t('2026-11-30', '09:00', '60'),
    speakers: [{ name: 'Philippa Oyelaran-Beck' }],
    topics: ['Artificial Intelligence'],
    services: ['Amazon Bedrock', 'Amazon Bedrock AgentCore'],
    roles: ['Developer / Engineer', 'Business Executive'],
    areasOfInterest: ['Agentic AI', 'Generative AI'],
    industries: ['Financial Services'],
    features: ['Lecture-style'],
  },
  {
    sessionId: 'QRS310',
    abbreviation: 'QRS310',
    title: 'Whiteboard a zero-trust perimeter for a hospital campus network',
    abstract: 'Bring the network diagram you are embarrassed about and leave with a segmentation plan that your auditors will sign.',
    type: 'Chalk talk',
    level: '300 – Advanced',
    venue: 'The Venetian',
    room: 'Marco Polo 701',
    isReservable: true,
    seatAvailability: 'available',
    sessionTime: t('2026-12-02', '14:30', '60'),
    speakers: [{ name: 'Barnaby Quenneville' }],
    topics: ['Security', 'Networking & Content Delivery'],
    services: ['AWS Verified Access', 'Amazon VPC'],
    roles: ['Security Professional'],
    areasOfInterest: ['Zero Trust'],
    industries: ['Healthcare & Life Sciences'],
    features: ['Interactive'],
  },
  {
    sessionId: 'QRS411',
    abbreviation: 'QRS411',
    title: 'Squeezing the last millisecond out of cross-shard joins',
    abstract: 'A hardcore look at the query planner internals that decide when your cross-shard join fans out and when it does not.',
    type: 'Chalk talk',
    level: '400 – Expert',
    venue: 'Wynn',
    room: 'Lafleur 2',
    isReservable: true,
    seatAvailability: 'unavailable',
    sessionTime: t('2026-12-04', '09:30', '60'),
    speakers: [{ name: 'Hortensia Blackwood' }],
    topics: ['Databases'],
    services: ['Amazon Aurora'],
    roles: ['Developer / Engineer'],
    areasOfInterest: ['Performance Optimization'],
    features: ['Interactive'],
  },
  {
    sessionId: 'QRS205',
    abbreviation: 'QRS205',
    title: 'Pairing with a robot: a week of agent-driven refactoring at Umbrella Logistics',
    abstract: 'Umbrella Logistics let an AI agent refactor a legacy dispatch service for a week. You will get the diff, the rollback, and the retro.',
    type: 'Workshop',
    level: '200 – Intermediate',
    venue: 'MGM Grand',
    room: 'Studio 7',
    isReservable: true,
    seatAvailability: 'veryLimited',
    sessionTime: t('2026-12-02', '10:00', '120'),
    speakers: [{ name: 'Cornelius Adebayo-Frost' }, { name: 'Philippa Oyelaran-Beck' }],
    topics: ['Artificial Intelligence', 'Developer Tools'],
    services: ['Kiro', 'Amazon Q Developer'],
    roles: ['Developer / Engineer'],
    areasOfInterest: ['Agentic AI'],
    features: ['Hands-on'],
  },
  {
    sessionId: 'QRS121',
    abbreviation: 'QRS121',
    title: 'Five things nobody tells you about your first data lake',
    abstract: 'A quick, opinionated tour of the mistakes almost every first data lake makes.',
    type: 'Lightning talk',
    level: '100 – Foundational',
    venue: 'The Venetian',
    room: 'Content Hub Theater',
    isReservable: false,
    seatAvailability: 'walkUp',
    sessionTime: t('2026-12-01', '15:15', '20'),
    speakers: [{ name: 'Octavia Rennick' }],
    topics: ['Analytics'],
    services: ['Amazon S3'],
    roles: ['Data Engineer'],
    features: ['Lecture-style'],
  },
  {
    sessionId: 'HALL01',
    abbreviation: 'HALL01',
    title: 'Expo',
    abstract: 'Visit the sponsor pavilion, the builder fair, and the Globex booth for swag.',
    type: 'Expo',
    venue: 'The Venetian',
    room: 'Hall D',
    isAllDaySession: true,
    sessionTime: t('2026-12-02', '10:00', '480'),
  },
];

const countBy = (items: Session[], key: (s: Session) => string | undefined) => {
  const out: Record<string, number> = {};
  for (const s of items) out[key(s) ?? ''] = (out[key(s) ?? ''] ?? 0) + 1;
  return out;
};

/**
 * A clean, invented output to mutate in the leak tests. It is generated with the snapshot's leak
 * index, as a guarded run would be: the fake snapshot has an "Expo" item, so the invented expo
 * gets a fallback title instead of an exact match.
 */
const cleanOutput = (): Session[] => generateBootstrapSessions({ seed: 11, groups: 40, leakIndex: new LeakIndex(FAKE_REAL) });

// ---------------------------------------------------------------------------
// Guardrail
// ---------------------------------------------------------------------------

describe('assertNoLeak', () => {
  const withSession = (patch: Partial<Session>): Session[] => {
    const out = cleanOutput();
    out[0] = { ...(out[0] as Session), ...patch };
    return out;
  };
  const leaksOf = (output: Session[]) => {
    try {
      assertNoLeak(FAKE_REAL, output);
    } catch (err) {
      expect(err).toBeInstanceOf(LeakError);
      return (err as LeakError).leaks;
    }
    return [];
  };

  it('passes on clean output', () => {
    expect(() => assertNoLeak(FAKE_REAL, cleanOutput())).not.toThrow();
    expect(findLeaks(FAKE_REAL, cleanOutput())).toEqual([]);
    expect(cleanOutput().find((s) => s.type === 'Expo')?.title).toBe('Expo (demo)');
  });

  it('flags an unguarded all-day title that exactly matches a real one', () => {
    const unguarded = generateBootstrapSessions({ seed: 11, groups: 40 });
    const leaks = findLeaks(FAKE_REAL, unguarded);
    expect(leaks.length).toBeGreaterThan(0);
    expect(leaks.every((l) => l.kind === 'title' && l.output === 'Expo')).toBe(true);
  });

  it('catches an exact title', () => {
    const leaks = leaksOf(withSession({ title: 'How Initech rebuilt its claims intake around AI agents' }));
    expect(leaks.some((l) => l.kind === 'title' && l.match === 'exact')).toBe(true);
  });

  it('catches an exact title that differs only in case and punctuation', () => {
    const leaks = leaksOf(withSession({ title: 'HOW INITECH REBUILT ITS CLAIMS-INTAKE AROUND AI AGENTS!' }));
    expect(leaks.some((l) => l.kind === 'title' && l.match === 'exact')).toBe(true);
  });

  it('catches a near-duplicate title (Jaccard ≥ 0.8)', () => {
    const near = 'Taming thundering herds in payment ledgers using Amazon Kinesis Data Streams';
    expect(jaccard(tokenSet(near), tokenSet(FAKE_REAL[0]?.title ?? ''))).toBeGreaterThanOrEqual(0.8);
    const leaks = leaksOf(withSession({ title: near }));
    expect(leaks.some((l) => l.kind === 'title' && l.match === 'near-duplicate')).toBe(true);
  });

  it('does not flag a title that merely shares vocabulary', () => {
    const leaks = leaksOf(withSession({ title: 'Designing streaming ingestion pipelines with Amazon Kinesis Data Streams' }));
    expect(leaks.filter((l) => l.kind === 'title')).toEqual([]);
  });

  it('catches a copied abstract sentence, and a lightly edited one', () => {
    const copied = leaksOf(
      withSession({
        abstract: 'This session is brand new. We walk through the replay tooling they built after a holiday outage. Bring questions.',
      }),
    );
    expect(copied.some((l) => l.kind === 'sentence')).toBe(true);

    const edited = leaksOf(
      withSession({ abstract: 'Payments teams at Globex shard all their ledgers by merchant to keep hot partitions from melting down.' }),
    );
    expect(edited.some((l) => l.kind === 'sentence' && l.match === 'near-duplicate')).toBe(true);
  });

  it('ignores copied sentences shorter than 25 characters', () => {
    expect(splitSentences(FAKE_REAL[0]?.abstract ?? '')).toContain('Short one.');
    const leaks = leaksOf(withSession({ abstract: 'Short one. A completely different second sentence about lakehouses.' }));
    expect(leaks.filter((l) => l.kind === 'sentence')).toEqual([]);
  });

  it('catches a real speaker name, alone or inside a speaker line or text', () => {
    const byName = leaksOf(withSession({ speakers: [{ name: 'Hortensia Blackwood, Principal Engineer, Example Corp' }] }));
    expect(byName.some((l) => l.kind === 'speaker')).toBe(true);
    const inText = leaksOf(withSession({ abstract: 'Featuring a live demo from Philippa Oyelaran-Beck and friends.' }));
    expect(inText.some((l) => l.kind === 'speaker')).toBe(true);
  });

  it('catches a real session code, with or without the DMO prefix and repeat suffix', () => {
    for (const code of ['QRS202', 'DMO-QRS202', 'DMO-XYZ301-R1', 'xyz301']) {
      const leaks = leaksOf(withSession({ abbreviation: code }));
      expect(leaks.some((l) => l.kind === 'code'), code).toBe(true);
    }
    const inTitle = leaksOf(withSession({ title: 'Follow-up to QRS411: more joins' }));
    expect(inTitle.some((l) => l.kind === 'code')).toBe(true);
    expect(baseCode('DMO-SVL301-R2')).toBe('SVL301');
  });
});

// ---------------------------------------------------------------------------
// Anonymize mode
// ---------------------------------------------------------------------------

describe('anonymize mode', () => {
  const output = anonymizeSessions(FAKE_REAL, { seed: 7 });

  it('keeps the venue set, type mix, level mix, dates and seat mix', () => {
    expect(output).toHaveLength(FAKE_REAL.length);
    expect(new Set(output.map((s) => s.venue))).toEqual(new Set(FAKE_REAL.map((s) => s.venue)));
    expect(countBy(output, (s) => s.type)).toEqual(countBy(FAKE_REAL, (s) => s.type));
    expect(countBy(output, (s) => s.level)).toEqual(countBy(FAKE_REAL, (s) => s.level));
    expect(countBy(output, (s) => `${s.sessionTime?.date}|${s.venue}`)).toEqual(countBy(FAKE_REAL, (s) => `${s.sessionTime?.date}|${s.venue}`));
    expect(countBy(output, (s) => s.seatAvailability)).toEqual(countBy(FAKE_REAL, (s) => s.seatAvailability));
    expect(output.filter((s) => s.isAllDaySession)).toHaveLength(1);
  });

  it('leaks nothing and uses DMO ids and codes', () => {
    expect(() => assertNoLeak(FAKE_REAL, output)).not.toThrow();
    for (const s of output) {
      expect(s.sessionId).toMatch(/^DMO-/);
      expect(s.abbreviation).toMatch(/^DMO-/);
    }
    expect(new Set(output.map((s) => s.sessionId)).size).toBe(output.length);
    const realRooms = new Set(FAKE_REAL.map((s) => s.room));
    for (const s of output) expect(realRooms.has(s.room)).toBe(false);
  });

  it('keeps the repeat structure', () => {
    const groups = [...repeatGroups(output).values()];
    expect(groups).toHaveLength(1);
    const [a, b] = groups[0] as Session[];
    expect(a?.title).toBe(b?.title);
    expect(a?.abstract).toBe(b?.abstract);
    expect([a?.sessionId, b?.sessionId].map((id) => id?.replace(/^.*(-R\d*)$/, '$1')).sort()).toEqual(['-R', '-R1']);
  });

  it('re-samples start times inside the real day bounds and re-samples tags from the real vocabulary', () => {
    const vocab = (f: 'services' | 'roles' | 'topics') => new Set(FAKE_REAL.flatMap((s) => s[f] ?? []));
    for (const s of output) {
      for (const f of ['services', 'roles', 'topics'] as const) for (const v of s[f] ?? []) expect(vocab(f).has(v)).toBe(true);
      if (s.isAllDaySession) continue;
      const sameDay = FAKE_REAL.filter((r) => !r.isAllDaySession && r.sessionTime?.date === s.sessionTime?.date);
      const start = toMinutes(s.sessionTime?.time ?? '');
      const dayStart = Math.min(...sameDay.map((r) => toMinutes(r.sessionTime?.time ?? '')));
      const dayEnd = Math.max(...sameDay.map((r) => toMinutes(r.sessionTime?.time ?? '') + Number(r.sessionTime?.length)));
      expect(start).toBeGreaterThanOrEqual(dayStart);
      expect(start + Number(s.sessionTime?.length)).toBeLessThanOrEqual(dayEnd);
    }
  });

  it('is deterministic for a seed, independent of input order', () => {
    const again = anonymizeSessions(FAKE_REAL.slice().reverse(), { seed: 7 });
    expect(toJson(again.map((s) => s.sessionId).sort())).toBe(toJson(output.map((s) => s.sessionId).sort()));
    expect(toJson(buildFixture({ mode: 'anonymized', seed: 7, generatedAt: '2026-01-01', source: FAKE_REAL }))).toBe(
      toJson(buildFixture({ mode: 'anonymized', seed: 7, generatedAt: '2026-01-01', source: FAKE_REAL.slice().reverse() })),
    );
  });

  it('parses snapshots as arrays, pages, or concatenated pages', () => {
    const [a, b, c] = FAKE_REAL;
    expect(parseSnapshot(JSON.stringify([a, b, c]))).toHaveLength(3);
    expect(parseSnapshot(JSON.stringify({ items: [a, b], totalCount: 3 }))).toHaveLength(2);
    expect(parseSnapshot(JSON.stringify([{ items: [a] }, { items: [b, c] }]))).toHaveLength(3);
    expect(parseSnapshot(`${JSON.stringify({ items: [a, b] })}\n${JSON.stringify({ items: [c, a] })}`).map((s) => s.sessionId)).toEqual([
      'XYZ301-R',
      'XYZ301-R1',
      'QRS202',
    ]);
  });
});

describe('build-demo-fixture CLI (--from)', () => {
  let dir: string;
  afterEach(() => {
    vi.doUnmock('../demo-fixture/anonymize');
    vi.resetModules();
    vi.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('writes an anonymized fixture when the guardrail passes', async () => {
    dir = mkdtempSync(join(tmpdir(), 'demo-fixture-'));
    const snap = join(dir, 'snapshot.catalog.json');
    writeFileSync(snap, JSON.stringify({ items: FAKE_REAL }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = await import('../build-demo-fixture');
    expect(main(['--from', snap, '--out', join(dir, 'out'), '--generated-at', '2026-01-01', '--snapshot-date', '2025-12-31'])).toBe(0);
    const doc = JSON.parse(readFileSync(join(dir, 'out', 'catalog.json'), 'utf8'));
    expect(doc.meta).toMatchObject({ dummyData: true, mode: 'anonymized', seed: 2026, snapshotDate: '2025-12-31', generatedAt: '2026-01-01' });
    expect(() => assertNoLeak(FAKE_REAL, doc.sessions)).not.toThrow();
  });

  it('refuses to write when the anonymized output leaks', async () => {
    dir = mkdtempSync(join(tmpdir(), 'demo-fixture-'));
    const snap = join(dir, 'snapshot.catalog.json');
    writeFileSync(snap, JSON.stringify(FAKE_REAL));
    vi.resetModules();
    // Simulate a broken anonymizer that passes real content through with fresh ids.
    vi.doMock('../demo-fixture/anonymize', () => ({
      anonymizeSessions: (src: Session[]) => src.map((s, i) => ({ ...s, sessionId: `DMO-TST${100 + i}`, abbreviation: `DMO-TST${100 + i}` })),
    }));
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((msg: string) => void errors.push(msg));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = await import('../build-demo-fixture');
    expect(main(['--from', snap, '--out', join(dir, 'out')])).toBe(1);
    expect(existsSync(join(dir, 'out', 'catalog.json'))).toBe(false);
    expect(errors.join('\n')).toMatch(/Refusing to write/);
  });

  it('refuses to read a snapshot from the committed fixtures directory', async () => {
    const { main } = await import('../build-demo-fixture');
    expect(() => main(['--from', resolve(__dirname, '../../fixtures/demo/catalog.json'), '--dry-run'])).toThrow(/Refusing to read/);
  });
});

// ---------------------------------------------------------------------------
// Bootstrap mode
// ---------------------------------------------------------------------------

describe('bootstrap mode', () => {
  let sessions: Session[];
  let regular: Session[];
  beforeAll(() => {
    sessions = buildFixture({ mode: 'bootstrap', seed: 2026, generatedAt: '2026-01-01' }).catalog.sessions;
    regular = sessions.filter((s) => !s.isAllDaySession);
  });
  const startOf = (s: Session) => toMinutes(s.sessionTime?.time ?? '');
  const endOf = (s: Session) => startOf(s) + Number(s.sessionTime?.length);

  it('is about 1,000 sessions and under 2 MB', () => {
    expect(sessions.length).toBeGreaterThan(900);
    expect(sessions.length).toBeLessThan(1100);
    expect(Buffer.byteLength(toJson({ sessions }))).toBeLessThan(2 * 1024 * 1024);
  });

  it('respects the day windows', () => {
    expect(validateSessions(sessions, { checkDayWindows: true })).toEqual([]);
    const tue = regular.filter((s) => s.sessionTime?.date === '2026-12-01');
    expect(tue.length).toBeGreaterThan(50);
    for (const s of tue) expect(startOf(s)).toBeGreaterThanOrEqual(toMinutes('11:30'));
    const fri = regular.filter((s) => s.sessionTime?.date === '2026-12-04');
    expect(fri.length).toBeGreaterThan(20);
    for (const s of fri) {
      expect(endOf(s)).toBeLessThanOrEqual(toMinutes('12:30'));
      expect(['Encore', 'The Venetian', 'Wynn']).toContain(s.venue);
    }
    for (const s of regular) {
      const w = DAY_WINDOWS.find((d) => d.date === s.sessionTime?.date);
      expect(w).toBeDefined();
      expect(startOf(s)).toBeGreaterThanOrEqual(toMinutes(w?.start ?? ''));
      expect(endOf(s)).toBeLessThanOrEqual(toMinutes(w?.end ?? ''));
      const minute = startOf(s) % 60;
      if (s.type === 'Lightning talk') expect([0, 15, 30, 45]).toContain(minute);
      else expect([0, 30]).toContain(minute);
    }
  });

  it('has unique sessionIds and well-formed repeat groups', () => {
    expect(new Set(sessions.map((s) => s.sessionId)).size).toBe(sessions.length);
    const groups = repeatGroups(sessions);
    expect(groups.size).toBeGreaterThan(50);
    for (const [base, group] of groups) {
      expect(group.length, base).toBeGreaterThanOrEqual(2);
      expect(new Set(group.map((s) => baseCode(s.abbreviation ?? ''))).size).toBe(1);
      expect(new Set(group.map((s) => s.title)).size).toBe(1);
      expect(new Set(group.map((s) => s.abstract)).size).toBe(1);
      expect(group.filter((s) => s.sessionId.endsWith('-R'))).toHaveLength(1);
      expect(new Set(group.map((s) => `${s.sessionTime?.date}|${s.venue}`)).size).toBe(group.length);
      expect(['Breakout session', 'Chalk talk', 'Workshop']).toContain(group[0]?.type);
    }
    // Titles are unique across different content.
    const titleToBase = new Map<string, string>();
    for (const s of regular) {
      const base = baseCode(s.abbreviation ?? '');
      expect(titleToBase.get(s.title) ?? base, s.title).toBe(base);
      titleToBase.set(s.title, base);
    }
  });

  it('looks like re:Invent: codes match topics, levels use en dashes, seats follow the rules', () => {
    for (const s of regular) {
      expect(s.abbreviation).toMatch(/^DMO-[A-Z]{3}\d{3,4}(-R\d*)?$/);
      const track = TRACK_BY_PREFIX.get((s.abbreviation ?? '').slice(4, 7));
      expect(track?.topic).toBe(s.topics?.[0]);
      expect(LEVELS).toContain(s.level);
      expect(s.services?.length ?? 0).toBeLessThanOrEqual(4);
      if (s.type === 'Lightning talk' || s.type === 'Innovation talk') {
        expect(s.seatAvailability).toBe('walkUp');
        expect(s.isReservable).toBe(false);
      }
      expect((s.speakers ?? []).length).toBeLessThanOrEqual(3);
      for (const sp of s.speakers ?? []) expect(sp.name?.split(', ')).toHaveLength(3);
    }
    for (const s of sessions.filter((x) => x.isAllDaySession)) {
      expect(s.seatAvailability).toBeUndefined();
      expect(s.isReservable).toBeUndefined();
    }
    const types = countBy(regular, (s) => s.type);
    expect(Object.entries(types).sort((a, b) => b[1] - a[1])[0]?.[0]).toBe('Breakout session');
    const venues = countBy(sessions, (s) => s.venue);
    expect(Object.entries(venues).sort((a, b) => b[1] - a[1])[0]?.[0]).toBe('The Venetian');
    expect(sessions.some((s) => s.experiences?.includes('Executive Summit'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Personas, determinism, committed fixture
// ---------------------------------------------------------------------------

describe('personas', () => {
  const { catalog, personas } = buildFixture({ mode: 'bootstrap', seed: 2026, generatedAt: '2026-01-01' });
  const byId = new Map(catalog.sessions.map((s) => [s.sessionId, s]));

  it('are fictional, spread across roles, and anchored to fitting sessions', () => {
    expect(personas.length).toBeGreaterThanOrEqual(3);
    expect(personas.length).toBeLessThanOrEqual(4);
    const hotels = ['harrahs', 'mgm-grand', 'wynn', 'park-mgm', 'venetian', 'caesars-palace', 'flamingo'];
    for (const p of personas) {
      expect(hotels).toContain(p.hotelId);
      const words = p.resumeText.split(/\s+/).length;
      expect(words).toBeGreaterThanOrEqual(120);
      expect(words).toBeLessThanOrEqual(200);
      expect(p.anchors.length).toBeGreaterThanOrEqual(2);
      expect(p.anchors.length).toBeLessThanOrEqual(3);
      for (const id of p.anchors) {
        const s = byId.get(id);
        expect(s, id).toBeDefined();
        expect(p.days).toContain(s?.sessionTime?.date);
        expect(p.profile.levels).toContain(Number(s?.level?.slice(0, 3)));
      }
    }
    expect(new Set(personas.map((p) => p.profile.seniority)).size).toBe(personas.length);
  });
});

describe('determinism', () => {
  it('mulberry32 streams are reproducible', () => {
    const a = createRng(42);
    const b = createRng(42);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });

  it('the same seed gives identical output; a different seed does not', () => {
    const one = buildFixture({ mode: 'bootstrap', seed: 99, generatedAt: '2026-01-01' });
    const two = buildFixture({ mode: 'bootstrap', seed: 99, generatedAt: '2026-01-01' });
    const other = buildFixture({ mode: 'bootstrap', seed: 100, generatedAt: '2026-01-01' });
    expect(toJson(one.catalog)).toBe(toJson(two.catalog));
    expect(toJson(one.personas)).toBe(toJson(two.personas));
    expect(toJson(one.catalog.sessions)).not.toBe(toJson(other.catalog.sessions));
  });

  it('the committed bootstrap fixture is up to date with the generator', () => {
    const path = resolve(__dirname, '../../fixtures/demo/catalog.json');
    if (!existsSync(path)) return;
    const committed = JSON.parse(readFileSync(path, 'utf8'));
    if (committed.meta?.mode !== 'bootstrap') return;
    const rebuilt = buildFixture({ mode: 'bootstrap', seed: committed.meta.seed, generatedAt: committed.meta.generatedAt });
    expect(toJson(rebuilt.catalog)).toBe(readFileSync(path, 'utf8'));
    expect(toJson(rebuilt.personas)).toBe(readFileSync(resolve(__dirname, '../../fixtures/demo/personas.json'), 'utf8'));
  });
});
