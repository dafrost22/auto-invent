/**
 * All scheduling math uses absolute instants (epoch milliseconds). Local wall-clock strings
 * only appear at the edges: catalog input (session times) and display/API output.
 */

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const EVENT_TZ = 'America/Los_Angeles';

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

type LocalParts = { y: number; mo: number; d: number; h: number; mi: number; s: number; weekday: number };
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localParts(epoch: number, tz: string): LocalParts {
  const out: Record<string, string> = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(epoch))) out[p.type] = p.value;
  return {
    y: Number(out.year),
    mo: Number(out.month),
    d: Number(out.day),
    h: Number(out.hour) % 24,
    mi: Number(out.minute),
    s: Number(out.second),
    weekday: WEEKDAYS[out.weekday ?? 'Sun'] ?? 0,
  };
}

/** Offset of `tz` from UTC at instant `epoch`, in ms (e.g. -8h for PST). */
export function tzOffsetMs(epoch: number, tz: string): number {
  const p = localParts(epoch, tz);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(epoch / 1000) * 1000;
}

/** Converts a local wall-clock date + time in `tz` to an instant. */
export function zonedToEpoch(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let epoch = guess - tzOffsetMs(guess, tz);
  // Re-check once in case the guess straddled a DST transition.
  const corrected = guess - tzOffsetMs(epoch, tz);
  if (corrected !== epoch) epoch = corrected;
  return epoch;
}

export type LocalDateTime = { date: string; time: string; weekday: number };

export function epochToLocal(epoch: number, tz: string): LocalDateTime {
  const p = localParts(epoch, tz);
  return {
    date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`,
    time: `${pad(p.h)}:${pad(p.mi)}`,
    weekday: p.weekday,
  };
}

/** Local date (YYYY-MM-DD) of an instant in `tz`. */
export const localDate = (epoch: number, tz: string) => epochToLocal(epoch, tz).date;

/** Converts a local window to [start, end) instants, handling after-midnight ends. */
export function windowToEpochs(
  w: { date: string; start: string; end: string; nextDay?: boolean },
  tz: string,
): [number, number] {
  const start = zonedToEpoch(w.date, w.start, tz);
  let end = zonedToEpoch(w.date, w.end, tz);
  if (w.nextDay || end <= start) end = zonedToEpoch(addDays(w.date, 1), w.end, tz);
  return [start, end];
}

export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * The Events API personal-time format: `YYYY-MM-DDTHH:MM:SS` as wall-clock time in the
 * event's own timezone (`tz`), with NO suffix. A trailing "Z" or an offset is rejected,
 * and the seconds must be 00.
 */
export function toPersonalTimeString(epoch: number, tz: string): string {
  const { date, time } = epochToLocal(Math.floor(epoch / MIN) * MIN, tz);
  return `${date}T${time}:00`;
}

/** Parses the API's suffix-less personal-time string, which is wall-clock time in `tz`. */
export function fromPersonalTimeString(s: string, tz: string): number {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(s);
  return m ? zonedToEpoch(m[1]!, m[2]!, tz) : Number.NaN;
}

/** Rounds to a 5-minute boundary (the API stores personal time in 5-minute increments). */
export function roundTo5(epoch: number, mode: 'floor' | 'ceil' | 'nearest' = 'nearest'): number {
  const step = 5 * MIN;
  if (mode === 'floor') return Math.floor(epoch / step) * step;
  if (mode === 'ceil') return Math.ceil(epoch / step) * step;
  return Math.round(epoch / step) * step;
}

/** Formats an instant for display in the event timezone. */
export function formatTime(epoch: number, tz: string, timeFormat: '12 hour' | '24 hour' = '12 hour'): string {
  const { time } = epochToLocal(epoch, tz);
  if (timeFormat === '24 hour') return time;
  const [h, m] = time.split(':').map(Number) as [number, number];
  const suffix = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12}${suffix}` : `${h12}:${pad(m)}${suffix}`;
}

export const minutesBetween = (a: number, b: number) => Math.round((b - a) / MIN);

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}
