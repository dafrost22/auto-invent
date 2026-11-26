import { normalizeName, type World } from './world';

/**
 * The agent panel is command-shaped, not open-ended chat. Each command maps to one intent
 * with well-defined arguments; the UI shows the resulting plan diff before applying it.
 * This parser needs no LLM; the local app can use Claude for phrasing it doesn't catch.
 */
export type Intent =
  | { intent: 'add_commitment'; args: { title: string; date: string | null; start: string | null; end: string | null; placeId: string | null; room: string | null; kind: 'meeting' | 'event' | 'party' | 'other' } }
  | { intent: 'running_late'; args: { minutes: number } }
  | { intent: 'session_full'; args: { hint: string } }
  | { intent: 'what_now'; args: { placeId: string | null } }
  | { intent: 'min_level'; args: { level: number } }
  | { intent: 'more_hands_on'; args: Record<string, never> }
  | { intent: 'less_walking'; args: Record<string, never> }
  | { intent: 'find_slot'; args: { date: string | null; durationMin: number; part: 'morning' | 'afternoon' | 'evening' | null; placeId: string | null } }
  | { intent: 'avoid'; args: { term: string } }
  | { intent: 'replay'; args: Record<string, never> }
  | { intent: 'unknown'; args: { text: string } };

const DAYS: Record<string, string> = {
  sun: '2026-11-29',
  sunday: '2026-11-29',
  mon: '2026-11-30',
  monday: '2026-11-30',
  tue: '2026-12-01',
  tues: '2026-12-01',
  tuesday: '2026-12-01',
  wed: '2026-12-02',
  wednesday: '2026-12-02',
  thu: '2026-12-03',
  thur: '2026-12-03',
  thurs: '2026-12-03',
  thursday: '2026-12-03',
  fri: '2026-12-04',
  friday: '2026-12-04',
};

const TIME = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/gi;

function parseTimes(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(TIME)) {
    const raw = m[0];
    const h0 = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const ap = m[3]?.toLowerCase();
    if (!m[2] && !ap) continue; // bare numbers are ambiguous ("30 min")
    if (h0 > 23 || min > 59 || /min|hour|hr/.test(s.slice((m.index ?? 0) + raw.length, (m.index ?? 0) + raw.length + 5))) continue;
    let h = h0;
    if (ap?.startsWith('p') && h < 12) h += 12;
    if (ap?.startsWith('a') && h === 12) h = 0;
    if (!ap && h < 8) h += 12; // "6:30" at a conference means evening
    out.push(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
  }
  return out;
}

function findDay(s: string, today?: string): string | null {
  if (/\btoday\b/i.test(s) && today) return today;
  if (/\btomorrow\b/i.test(s) && today) {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  for (const w of s.toLowerCase().split(/[^a-z]+/)) if (DAYS[w]) return DAYS[w]!;
  return null;
}

export function findPlace(world: World, s: string): string | null {
  const n = ` ${normalizeName(s)} `;
  let best: { id: string; len: number } | null = null;
  for (const [alias, id] of world.aliases) {
    if (alias.length >= 3 && n.includes(` ${alias} `) && (!best || alias.length > best.len)) best = { id, len: alias.length };
  }
  for (const p of world.places.values()) {
    const a = normalizeName(p.name);
    if (a.length >= 3 && n.includes(` ${a} `) && (!best || a.length > best.len)) best = { id: p.id, len: a.length };
  }
  return best?.id ?? null;
}

const DAY_WORD = /\b(?:on\s+)?(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|today|tonight|tomorrow)\b/i;
const CLOCK = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i;
const EDGE = /^(?:[\s,;:.\-–]|\b(?:the|in|at|inside|of|resort|hotel|casino)\b)+|(?:[\s,;:.\-–]|\b(?:the|in|at|inside|of|from|resort|hotel|casino)\b)+$/gi;

/**
 * The spot inside the property, from "at the Rooftop Bar, Venetian 8pm": what follows "at", up to
 * the time or the day, with the property's own name taken out.
 */
export function roomFrom(world: World, text: string, placeId: string | null): string | null {
  const m = text.match(/\s(?:at|@)\s+(.+)$/i);
  if (!m || !placeId) return null;
  let seg = m[1]!;
  const cut = [seg.search(CLOCK), seg.search(DAY_WORD)].filter((i) => i >= 0);
  if (cut.length) seg = seg.slice(0, Math.min(...cut));
  const names = [world.places.get(placeId)?.name ?? '', ...[...world.aliases].filter(([, id]) => id === placeId).map(([alias]) => alias)]
    .map(normalizeName)
    .filter((n) => n.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const n of names) {
    const words = n.split(' ').map((w) => w.replace(/[^a-z0-9]/g, ''));
    seg = seg.replace(new RegExp(`\\b(?:the\\s+)?${words.join('[^a-z0-9]+')}\\b`, 'i'), ' ');
  }
  seg = seg.replace(/\s+/g, ' ').replace(EDGE, '').trim();
  return seg.length >= 2 ? seg : null;
}

export function parseCommand(text: string, world: World, today?: string): Intent {
  const t = text.trim();
  const lower = t.toLowerCase();

  const late = lower.match(/(?:running|about|be|i'?m|am)?\s*(\d{1,3})\s*(?:min(?:ute)?s?|m)\s*(?:late|behind)/) ?? lower.match(/late by (\d{1,3})/);
  if (late) return { intent: 'running_late', args: { minutes: Number(late[1]) } };

  if (/\b(what now|what'?s next|what should i (do|go to)|i'?m free|got time)\b/.test(lower)) {
    return { intent: 'what_now', args: { placeId: findPlace(world, t) } };
  }

  if (/\b(full|no seats|can'?t get in|line is too long|turned away)\b/.test(lower)) {
    return { intent: 'session_full', args: { hint: t.replace(/\b(is|was|it'?s|full|no seats|can'?t get in)\b/gi, '').trim() } };
  }

  const lvl = lower.match(/(?:under|below|less than|nothing under|no)\s*(\d)00/);
  if (lvl && /level|swap|drop|remove|skip|nothing|no /.test(lower)) return { intent: 'min_level', args: { level: Number(lvl[1]) * 100 } };

  if (/\b(hands[- ]on|more workshops|more builders)\b/.test(lower)) return { intent: 'more_hands_on', args: {} };
  if (/\b(less walking|walk less|my feet|too much walking|stay put)\b/.test(lower)) return { intent: 'less_walking', args: {} };
  if (/\bre:?play\b/.test(lower) && /\b(going|add|attend|yes)\b/.test(lower)) return { intent: 'replay', args: {} };

  const slot = lower.match(/find\s+(?:me\s+)?(?:a\s+)?(\d{1,3})\s*(min(?:ute)?s?|hours?|hrs?)/);
  if (slot || /\bfind (a )?(time|slot)\b/.test(lower)) {
    const n = slot ? Number(slot[1]) : 30;
    const durationMin = slot && /h/.test(slot[2] ?? '') ? n * 60 : n;
    const part = (lower.match(/\b(morning|afternoon|evening)\b/)?.[1] ?? null) as 'morning' | 'afternoon' | 'evening' | null;
    return { intent: 'find_slot', args: { date: findDay(lower, today), durationMin, part, placeId: findPlace(world, t) } };
  }

  const avoid = lower.match(/^(?:no|avoid|skip|nothing about|drop)\s+(.{3,60})$/);
  if (avoid) return { intent: 'avoid', args: { term: avoid[1]!.replace(/\bsessions?\b/, '').trim() } };

  if (/\b(add|have|got|booked|schedule)\b/.test(lower) || parseTimes(t).length > 0) {
    const times = parseTimes(t);
    const placeId = findPlace(world, t);
    // An explicit meeting or call wins; otherwise social words beat "customer" ("customer
    // appreciation reception" is a party, and can be one of several options that evening).
    const kind: 'meeting' | 'event' | 'party' | 'other' = /\b(meeting|call|1:1)\b/.test(lower)
      ? 'meeting'
      : /\b(party|reception|happy hour|drinks|mixer|social)\b/.test(lower)
        ? 'party'
        : /\b(meet|customer)\b/.test(lower)
          ? 'meeting'
          : /\b(dinner|lunch|breakfast|event|show|meetup)\b/.test(lower)
            ? 'event'
            : 'other';
    const title =
      t
        // "a" and "an" are dropped only as whole words ("add Awards ceremony" keeps its A), and a
        // day only as a whole day name ("Sundowner" is not Sunday).
        .replace(/^(please\s+)?(add|i have|i've got|got|have|schedule|booked)\s+((a|an)\s+)?/i, '')
        .replace(/\s+(at|@)\s+.*$/i, '')
        .replace(/\s+(on\s+)?(mon(day)?|tue(s|sday)?|wed(nesday)?|thu(r|rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?)\b.*$/i, '')
        .replace(TIME, '')
        .trim() || 'Commitment';
    return {
      intent: 'add_commitment',
      args: { title: cap(title), date: findDay(lower, today), start: times[0] ?? null, end: times[1] ?? null, placeId, room: roomFrom(world, t, placeId), kind },
    };
  }

  return { intent: 'unknown', args: { text: t } };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
