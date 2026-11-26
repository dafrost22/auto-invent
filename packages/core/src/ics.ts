import { whereOf } from './commitments';
import type { Catalog } from './catalog';
import type { WeekPlan } from './plan-types';
import type { World } from './world';
import { zonedToEpoch } from './time';

/** Builds an iCalendar file for the plan. Demo exports carry the dummy-data notice. */
export function buildIcs(week: WeekPlan, catalog: Catalog, world: World, opts: { demo: boolean; calendarName?: string }): string {
  const notice = 'Demo mode: dummy data, not the real re:Invent 2026 catalog.';
  const calName = `${opts.demo ? '[DEMO] ' : ''}${opts.calendarName ?? 'auto:Invent — re:Invent 2026'}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//auto:Invent//re:Invent planner//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${esc(calName)}`,
  ];
  const place = (id: string | null) => (id ? world.places.get(id)?.name ?? id : '');
  const stamp = ics(Date.now());
  for (const d of week.days) {
    for (const i of d.items) {
      let summary = '';
      let desc: string[] = [];
      let location = '';
      switch (i.kind) {
        case 'session': {
          const s = catalog.byId.get(i.sessionId);
          summary = `${s?.code ? `${s.code} ` : ''}${s?.title ?? i.sessionId}`;
          desc = [i.reasons.join('; '), s?.room ? `Room: ${s.room}` : '', i.planB.length ? `Plan B: ${i.planB.map((p) => catalog.byId.get(p.sessionId)?.title ?? p.sessionId).join(' | ')}` : ''];
          location = [place(i.placeId), s?.room].filter(Boolean).join(', ');
          break;
        }
        case 'travel':
          summary = `${cap(i.leg.mode)} to ${place(i.leg.to)}`;
          desc = [...i.leg.steps, i.leg.reason, 'Times are estimates.'];
          location = place(i.leg.from);
          break;
        case 'commitment':
          summary = i.title;
          location = whereOf(week.request.commitments.find((c) => c.id === i.commitmentId) ?? {}, place(i.placeId));
          break;
        case 'meal':
          if (i.boxed) continue;
          summary = i.meal === 'lunch' ? 'Lunch' : 'Breakfast';
          desc = ['Meal times and places are prior-year info.'];
          location = place(i.placeId);
          break;
        case 'program':
          summary = i.title;
          location = place(i.placeId);
          break;
        default:
          continue;
      }
      if (opts.demo) desc.unshift(notice);
      lines.push(
        'BEGIN:VEVENT',
        `UID:${esc(i.id)}@auto-invent`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${ics(i.start)}`,
        `DTEND:${ics(Math.max(i.end, i.start + 60_000))}`,
        `SUMMARY:${esc(summary)}`,
        ...(location ? [`LOCATION:${esc(location)}`] : []),
        ...(desc.filter(Boolean).length ? [`DESCRIPTION:${esc(desc.filter(Boolean).join('\n'))}`] : []),
        'END:VEVENT',
      );
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function ics(epoch: number): string {
  return new Date(epoch).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function fold(line: string): string {
  if (line.length <= 74) return line;
  const parts: string[] = [];
  for (let i = 0; i < line.length; i += 73) parts.push((i ? ' ' : '') + line.slice(i, i + 73));
  return parts.join('\r\n');
}

export type ParsedIcsEvent = { title: string; start: number; end: number; location: string };

/** Minimal .ics reader for "paste an invite": first VEVENT's summary, times and location. */
export function parseIcsEvent(text: string, fallbackTz = 'America/Los_Angeles'): ParsedIcsEvent | null {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const ev = unfolded.match(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/)?.[1];
  if (!ev) return null;
  const field = (name: string) => ev.match(new RegExp(`^${name}(;[^:\\n]*)?:(.*)$`, 'm'));
  const when = (name: string): number | null => {
    const m = field(name);
    if (!m) return null;
    const params = m[1] ?? '';
    const v = m[2]!.trim();
    const d = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/);
    if (!d) return null;
    const date = `${d[1]}-${d[2]}-${d[3]}`;
    const time = d[4] ? `${d[4]}:${d[5]}` : '00:00';
    if (d[7]) return Date.parse(`${date}T${time}:00Z`);
    const tz = params.match(/TZID=([^;:]+)/)?.[1] ?? fallbackTz;
    return zonedToEpoch(date, time, tz);
  };
  const start = when('DTSTART');
  if (start === null) return null;
  const end = when('DTEND') ?? start + 60 * 60_000;
  const unesc = (s: string) => s.replace(/\\n/g, ' ').replace(/\\([,;\\])/g, '$1').trim();
  return { title: unesc(field('SUMMARY')?.[2] ?? 'Event'), start, end, location: unesc(field('LOCATION')?.[2] ?? '') };
}
