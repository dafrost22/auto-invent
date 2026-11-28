import type { PersonalTime, PersonalTimeInput, Schedule } from './api/types';
import { otherOptions, whereOf } from './commitments';
import type { PlanItem, SessionItem, TravelItem, WeekPlan } from './plan-types';
import { addDays, formatTime, localDate, MIN, roundTo5, toPersonalTimeString, zonedToEpoch } from './time';
import type { World } from './world';

/** Marks personal-time entries auto:Invent owns, so sync never touches the attendee's own. */
export const SYNC_MARKER = '(auto:Invent)';
/** The marker as it was first written. The API refuses square brackets, but an entry that has it is still ours. */
const OLD_MARKER = '[auto:Invent]';

/** Whether auto:Invent wrote this personal-time entry. */
export function isSyncEntry(p: { description?: string | null | undefined }): boolean {
  const d = p.description ?? '';
  return d.startsWith(SYNC_MARKER) || d.startsWith(OLD_MARKER);
}

export type SyncPlan = {
  favoritesToAdd: string[];
  /**
   * Favorites auto:Invent added earlier whose sessions are no longer in the plan. A sync never
   * removes them: writing a plan only adds. They are handed to the attendee, who removes them
   * one by one or not at all.
   */
  staleFavorites: string[];
  personalTimeToCreate: PersonalTimeInput[];
  personalTimeToDelete: string[];
  /** Entries already correct. */
  unchanged: number;
};

export type SyncOptions = {
  includeTravel: boolean;
  includeCommitments: boolean;
  includeMeals: boolean;
  /** Favorites auto:Invent added before (tracked locally), so they can be cleaned up. */
  managedFavorites: string[];
  /** Also favorite each session's Plan B (favorites don't hold seats), for reservation day. */
  includeBackups?: boolean;
  /** false: a favorites-only sync. Personal time on the official schedule is left exactly as it is. */
  personalTime?: boolean;
  /** false: travel and events only. Favorites on the official schedule are left exactly as they are. */
  favorites?: boolean;
};

const MODE_LABEL: Record<string, string> = {
  walk: 'Walk',
  shuttle: 'Shuttle',
  monorail: 'Monorail',
  cab: 'Cab',
  accessible: 'Accessible ride',
};

/**
 * How an option the plan doesn't route to is titled on the official schedule. The pick for a
 * slot is written under its own name; what the attendee holds beside it is marked, so the two
 * read apart in a schedule that lists them at the same time.
 */
export const OPTION_PREFIX = 'Option: ';
export const optionTitle = (title: string) => `${OPTION_PREFIX}${title}`;

/** Personal-time entries the plan wants on the attendee's official schedule. */
export function desiredPersonalTime(week: WeekPlan, world: World, opts: SyncOptions): PersonalTimeInput[] {
  const out: PersonalTimeInput[] = [];
  const name = (id: string | null) => (id ? world.places.get(id)?.name ?? id : '');
  for (const d of week.days) {
    for (const i of d.items) {
      if (i.kind === 'travel' && opts.includeTravel && i.leg.minutes >= 4) {
        const t = i as TravelItem;
        const dest = name(t.leg.to);
        out.push(
          ...personalTimeEntries(t.leaveBy, t.end, {
            title: `${MODE_LABEL[t.leg.mode] ?? 'Travel'} to ${dest}`,
            lines: [
              `Leave by ${formatTime(t.leaveBy, world.tz)}.`,
              t.leg.reason && t.leg.mode === 'cab' ? `Why a cab: ${t.leg.reason}.` : '',
              ...t.leg.steps,
              t.leg.estimate ? 'Times are estimates.' : '',
            ],
            location: dest,
          }, world.tz),
        );
      } else if (i.kind === 'commitment' && opts.includeCommitments) {
        // The other options for this slot ride along, so they're on the phone too.
        const all = week.request.commitments ?? [];
        const others = otherOptions(all, i.commitmentId);
        const lines = others.length ? [`Other options: ${others.map((o) => `${o.title} (${formatTime(o.start, world.tz)}, ${whereOf(o, name(o.placeId))})`).join('; ')}.`] : [];
        const location = whereOf(all.find((c) => c.id === i.commitmentId) ?? {}, name(i.placeId));
        out.push(...personalTimeEntries(i.start, i.end, { title: i.title, lines, location }, world.tz));
      } else if (i.kind === 'meal' && opts.includeMeals && !i.boxed && i.end - i.start >= 15 * MIN) {
        out.push(
          ...personalTimeEntries(i.start, i.end, {
            title: i.meal === 'lunch' ? 'Lunch' : 'Breakfast',
            lines: ['Meal times and places are prior-year info.'],
            location: name(i.placeId),
          }, world.tz),
        );
      }
    }
  }
  if (opts.includeCommitments) {
    // What the attendee holds beside a pick is still theirs: each option gets its own entry,
    // marked as one. Travel is only ever written for the pick.
    const dates = new Set(week.days.map((d) => d.date));
    const all = week.request.commitments ?? [];
    for (const c of all) {
      if (!c.standby || !dates.has(localDate(c.start, world.tz))) continue;
      const pick = c.group ? all.find((x) => x.group === c.group && !x.standby) : undefined;
      const lines = [pick ? `One of your options for this time. Your plan goes to ${pick.title}.` : 'Set aside for something else you hold at this time.', 'Switch in auto:Invent.'];
      out.push(...personalTimeEntries(c.start, c.end, { title: optionTitle(c.title), lines, location: whereOf(c, name(c.placeId)) }, world.tz));
    }
  }
  return out;
}

/** Field limits for personal time (Events API `PersonalTimeInput`). */
export const PERSONAL_TIME_LIMITS = { title: 128, description: 250, location: 255 } as const;
/** The shortest block the API accepts. The docs only ask for 5-minute steps, but a 5-minute block is refused. */
export const PERSONAL_TIME_MIN_MINUTES = 10;

/** Title suffix for the part of a block after local midnight. */
export const CONTINUED_SUFFIX = ' (continued)';

// What the API does with personal-time text, checked against the live service on 2026-11-27:
// square brackets are refused outright (400), an "&" cuts the field off where it stands, a "%"
// can blank the whole field, and a "+" comes back as a space. None of that is reported as an
// error, so they are written out as words. Parentheses, quotes, dashes, accents, "…" and "<"
// are stored as sent.
const AS_WORDS: Record<string, string> = { '&': ' and ', '+': ' plus ', '%': ' percent' };
// Other builders report 400s on these too, and on emoji. Unconfirmed, so we still avoid them
// rather than find out on the attendee's schedule.
const RISKY_CHARS = /[{}|^\\`[\]]/g;
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;

/** Makes free text safe for a personal-time field: nothing the API refuses or mangles, one line, within `max`. */
export function cleanPersonalTimeText(s: string, max: number): string {
  const out = s
    .replace(EMOJI, '')
    .replace(/[&+%]/g, (ch) => AS_WORDS[ch]!)
    .replace(RISKY_CHARS, (ch) => (ch === '[' || ch === '{' ? '(' : ch === ']' || ch === '}' ? ')' : ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return out.length <= max ? out : `${out.slice(0, max - 1).trimEnd()}…`;
}

/**
 * API-valid personal-time entries for [start, end): rounded out to 5-minute boundaries and
 * written in the event's timezone. A block can't cross local midnight, so a late one (the
 * trip back from re:Play) is split into a part ending 23:55 and a continuation from 00:00.
 * A block shorter than the API accepts is stretched: later if there's room before midnight,
 * otherwise earlier. The description always starts with {@link SYNC_MARKER}, so sync can
 * tell the entries are ours.
 */
export function personalTimeEntries(
  start: number,
  end: number,
  f: { title: string; lines?: string[]; location?: string },
  tz: string,
): PersonalTimeInput[] {
  const step = 5 * MIN;
  const shortest = PERSONAL_TIME_MIN_MINUTES * MIN;
  const s0 = roundTo5(start, 'floor');
  let e = roundTo5(end, 'ceil');
  if (e <= s0) e = s0 + step;
  const title = cleanPersonalTimeText(f.title, PERSONAL_TIME_LIMITS.title - CONTINUED_SUFFIX.length) || 'Personal time';
  const body = cleanPersonalTimeText((f.lines ?? []).filter(Boolean).join(' '), PERSONAL_TIME_LIMITS.description - SYNC_MARKER.length - 1);
  const description = body ? `${SYNC_MARKER} ${body}` : SYNC_MARKER;
  const location = f.location ? cleanPersonalTimeText(f.location, PERSONAL_TIME_LIMITS.location) : '';

  const out: PersonalTimeInput[] = [];
  for (let s = s0; s < e; ) {
    const midnight = zonedToEpoch(addDays(localDate(s, tz), 1), '00:00', tz);
    const latest = midnight - step;
    let from = s;
    let to = e < midnight ? e : latest;
    if (to > from) {
      if (to - from < shortest) to = Math.min(from + shortest, latest);
      if (to - from < shortest) from = to - shortest;
      out.push({
        startDateTime: toPersonalTimeString(from, tz),
        endDateTime: toPersonalTimeString(to, tz),
        title: out.length ? `${title}${CONTINUED_SUFFIX}` : title,
        description,
        ...(location ? { location } : {}),
      });
    }
    s = midnight;
  }
  return out;
}

// Both sides are API strings in the event's timezone; compare to the minute.
const place = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * An entry already on the schedule that says what we want it to. A different location counts
 * (the venue was filled in since), but a missing one doesn't: an entry is never rewritten just
 * because the API didn't echo the location back.
 */
export const samePersonalTime = (a: PersonalTime, b: PersonalTimeInput) =>
  a.title === b.title &&
  a.startDateTime.slice(0, 16) === b.startDateTime.slice(0, 16) &&
  a.endDateTime.slice(0, 16) === b.endDateTime.slice(0, 16) &&
  (!place(a.location) || !place(b.location) || place(a.location) === place(b.location));

/** Diffs the plan against the attendee's current official schedule. Only our own entries change. */
export function computeSync(week: WeekPlan, schedule: Schedule, world: World, opts: SyncOptions): SyncPlan {
  const sessions = week.days.flatMap((d) => d.items.filter((i): i is SessionItem => i.kind === 'session'));
  const planned = new Set([
    ...sessions.map((i) => i.sessionId),
    ...(opts.includeBackups ? sessions.flatMap((i) => i.planB.map((b) => b.sessionId)) : []),
    // Must-sees are always favorites, even ones that clashed or don't have a time yet,
    // and so is anything the attendee asked to keep as a favorite without planning it.
    ...week.request.anchors,
    ...(week.request.extraFavorites ?? []),
    // Set aside for a clashing pick, but still theirs.
    ...(week.request.sidelined ?? []),
  ]);
  const fav = new Set(schedule.favorites);
  const reserved = new Set(schedule.reserved);
  const touch = opts.favorites !== false;
  const favoritesToAdd = touch ? [...planned].filter((id) => !fav.has(id) && !reserved.has(id)) : [];
  // Only ever ones auto:Invent added itself; the attendee's own favorites are never in this list.
  const staleFavorites = touch ? opts.managedFavorites.filter((id) => fav.has(id) && !planned.has(id)) : [];

  if (opts.personalTime === false) return { favoritesToAdd, staleFavorites, personalTimeToCreate: [], personalTimeToDelete: [], unchanged: 0 };
  const desired = desiredPersonalTime(week, world, opts);
  const ours = schedule.personalTime.filter(isSyncEntry);
  const keep = new Set<string>();
  const toCreate: PersonalTimeInput[] = [];
  for (const want of desired) {
    const match = ours.find((p) => !keep.has(p.personalTimeId) && samePersonalTime(p, want));
    if (match) keep.add(match.personalTimeId);
    else toCreate.push(want);
  }
  return {
    favoritesToAdd,
    staleFavorites,
    personalTimeToCreate: toCreate,
    personalTimeToDelete: ours.filter((p) => !keep.has(p.personalTimeId)).map((p) => p.personalTimeId),
    unchanged: keep.size,
  };
}

/** Items that the plan can offer one-tap reservations for (reservable, not yet reserved). */
export function reservable(items: PlanItem[], schedule: Schedule | null): string[] {
  const reserved = new Set(schedule?.reserved ?? []);
  return items.filter((i): i is SessionItem => i.kind === 'session' && !reserved.has(i.sessionId)).map((i) => i.sessionId);
}
