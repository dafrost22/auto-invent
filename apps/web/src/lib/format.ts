import { formatTime, type Mode, type World } from '@auto-invent/core';

export const MODE_COLOR: Record<Mode, string> = {
  stay: 'var(--m-stay)',
  walk: 'var(--m-walk)',
  shuttle: 'var(--m-shuttle)',
  monorail: 'var(--m-monorail)',
  cab: 'var(--m-cab)',
  accessible: 'var(--m-accessible)',
};

export const MODE_LABEL: Record<Mode, string> = {
  stay: 'Stay',
  walk: 'Walk',
  shuttle: 'Shuttle',
  monorail: 'Monorail',
  cab: 'Cab',
  accessible: 'Accessible ride',
};

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parts = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  return { dow: d.getUTCDay(), day: d.getUTCDate(), mon: d.getUTCMonth() };
};

export const dayShort = (date: string) => DOW[parts(date).dow]!;
export const dayNum = (date: string) => parts(date).day;
export const dayLong = (date: string) => {
  const p = parts(date);
  return `${DOW_LONG[p.dow]}, ${MON[p.mon]} ${p.day}`;
};

export const tf = (world: World) => (ms: number) => formatTime(ms, world.tz);

export const placeName = (world: World, id: string | null | undefined) => (id ? world.places.get(id)?.name ?? id : 'Wherever you are');

export const miles = (km: number) => `${(km * 0.621371).toFixed(1)} mi`;

export const minutes = (m: number) => {
  const r = Math.round(m);
  return r >= 60 ? `${Math.floor(r / 60)} h ${r % 60 ? `${r % 60} min` : ''}`.trim() : `${r} min`;
};

export function relative(ms: number, now: number): string {
  const d = Math.round((ms - now) / 60_000);
  if (d <= 0) return d > -2 ? 'now' : `${-d} min ago`;
  if (d < 60) return `in ${d} min`;
  return `in ${Math.floor(d / 60)} h ${d % 60} min`;
}
