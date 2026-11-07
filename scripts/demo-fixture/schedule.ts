/**
 * Days, session windows, the start-time grid and generic room allocation.
 * All times are local wall-clock in America/Los_Angeles.
 */
import type { Rng, Weighted } from './rng';
import { GENERIC_VENUE_ROOMS, VENUES, type VenueDef } from './vocab';

export const EVENT_TIMEZONE = 'America/Los_Angeles';

export type DayWindow = {
  date: string;
  weekday: string;
  /** First allowed start, HH:MM. */
  start: string;
  /** Nothing may end after this, HH:MM. */
  end: string;
  venues: readonly string[];
};

const ALL_VENUES = VENUES.map((v) => v.name);
export const FRIDAY_VENUES = ['Encore', 'The Venetian', 'Wynn'] as const;

/** Session windows for re:Invent 2026 (public program: keynote Tuesday morning, Friday half day in the north cluster). */
export const DAY_WINDOWS: readonly DayWindow[] = [
  { date: '2026-11-30', weekday: 'Mon', start: '08:00', end: '17:30', venues: ALL_VENUES },
  { date: '2026-12-01', weekday: 'Tue', start: '11:30', end: '17:30', venues: ALL_VENUES },
  { date: '2026-12-02', weekday: 'Wed', start: '08:00', end: '17:30', venues: ALL_VENUES },
  { date: '2026-12-03', weekday: 'Thu', start: '08:00', end: '17:30', venues: ALL_VENUES },
  { date: '2026-12-04', weekday: 'Fri', start: '08:00', end: '12:30', venues: FRIDAY_VENUES },
];

export const EVENT_DATES = DAY_WINDOWS.map((d) => d.date);

export function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim());
  if (!m) return Number.NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function fromMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function weekdayOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] ?? '?';
}

/**
 * Weighted start times for a session of `length` minutes in a window. Starts are on :00 or :30
 * (lightning talks may also use :15 and :45), and nothing ends after the window closes.
 */
export function startTimeGrid(window: DayWindow, length: number, allowQuarterHours: boolean): Weighted<number> {
  const first = toMinutes(window.start);
  const last = toMinutes(window.end) - length;
  const out: Array<[number, number]> = [];
  for (let t = first; t <= last; t += 15) {
    const minute = t % 60;
    let w: number;
    if (minute === 0) w = 1;
    else if (minute === 30) w = 0.55;
    else if (allowQuarterHours) w = 0.5;
    else continue;
    const hour = Math.floor(t / 60);
    if (hour === 12) w *= 0.75; // lunch dip
    if (t === first) w *= 0.85;
    if (t + length > toMinutes(window.end) - 60) w *= 0.8; // late-afternoon taper
    out.push([t, w]);
  }
  return out;
}

export const overlaps = (a: readonly [number, number], b: readonly [number, number], gap = 0) =>
  a[0] < b[1] + gap && b[0] < a[1] + gap;

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

type Room = { name: string; busy: Map<string, Array<[number, number]>> };

/**
 * Assigns generic room names so that no two sessions share a room at the same time.
 * First-fit, so callers must allocate in a deterministic order.
 */
export class RoomAllocator {
  private readonly rooms = new Map<string, Room[]>();

  allocate(venue: string, roomClass: 'hall' | 'room', date: string, start: number, end: number): string {
    const key = `${venue}|${roomClass}`;
    let list = this.rooms.get(key);
    if (!list) {
      list = [];
      this.rooms.set(key, list);
    }
    for (const room of list) {
      const busy = room.busy.get(date) ?? [];
      if (!busy.some((iv) => overlaps(iv, [start, end]))) {
        busy.push([start, end]);
        room.busy.set(date, busy);
        return room.name;
      }
    }
    const def: Pick<VenueDef, 'hall' | 'room'> = VENUES.find((v) => v.name === venue) ?? GENERIC_VENUE_ROOMS;
    const name = roomClass === 'hall' ? def.hall(list.length) : def.room(list.length);
    list.push({ name, busy: new Map([[date, [[start, end]]]]) });
    return name;
  }
}

/** Pick a venue for a day, with an optional per-venue weight multiplier. */
export function pickVenue(rng: Rng, window: DayWindow, boost?: (venue: string) => number): string {
  const options = VENUES.filter((v) => window.venues.includes(v.name)).map((v) => [v.name, v.weight * (boost?.(v.name) ?? 1)] as const);
  return rng.weighted(options);
}
