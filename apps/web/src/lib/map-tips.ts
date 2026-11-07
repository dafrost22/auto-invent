import { routedPath, type Place, type Stop, type World } from '@auto-invent/core';
import { MODE_LABEL, minutes } from './format';
import { swatchStyle, type FlowMode } from './flow';
import type { RouteStop, RouteTrip } from './route-model';

/**
 * Map tooltips, styled as Strip wayfinding signs: navy panel, a sodium rule on top, an eyebrow
 * saying what kind of thing you're pointing at, then the name and the few facts that matter.
 * Built as DOM (never HTML strings), since session titles come from the catalog.
 */

type T = (ms: number) => string;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function sign(eyebrow: string, title: string | HTMLElement, accent?: { swatch?: FlowMode; chip?: string; chipClass?: string }): HTMLElement {
  const root = el('div', 'tip');
  const eb = el('div', 'tip-eyebrow');
  if (accent?.swatch) {
    const sw = el('i', 'flow-swatch');
    for (const [k, v] of Object.entries(swatchStyle(accent.swatch) as Record<string, string | number>)) {
      if (k.startsWith('--')) sw.style.setProperty(k, String(v));
      else sw.style.setProperty(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), typeof v === 'number' ? `${v}px` : v);
    }
    eb.append(sw);
  }
  if (accent?.chip) eb.append(el('span', `tip-chip ${accent.chipClass ?? ''}`, accent.chip));
  eb.append(el('span', undefined, eyebrow));
  const h = el('div', 'tip-title');
  if (typeof title === 'string') h.textContent = title;
  else h.append(title);
  root.append(eb, h);
  return root;
}

function rows(root: HTMLElement, pairs: Array<[string, string] | null>) {
  const dl = el('dl', 'tip-rows');
  for (const p of pairs) {
    if (!p) continue;
    dl.append(el('dt', undefined, p[0]), el('dd', undefined, p[1]));
  }
  root.append(dl);
}

function fromTo(a: string, b: string): HTMLElement {
  const s = el('span');
  s.append(document.createTextNode(a), el('span', 'tip-arrow', ' → '), document.createTextNode(b));
  return s;
}

/** A trip, and which part of it the pointer is on. */
export function tripTip(world: World, trip: RouteTrip, total: number, part: number, t: T): HTMLElement {
  const { leg, leaveBy, arriveBy } = trip.item;
  const name = (id: string) => world.places.get(id)?.name ?? id;
  const mode = trip.parts[part]?.mode ?? (leg.mode as FlowMode);
  const root = sign(`Trip ${trip.n} of ${total} · ${MODE_LABEL[leg.mode]}`, fromTo(name(leg.from), name(leg.to)), { swatch: mode });
  rows(root, [
    ['Leave', t(leaveBy)],
    ['Arrive', t(arriveBy)],
    ['Takes', `${minutes(Math.round(leg.minutes))}${leg.estimate ? ' (estimate)' : ''}`],
    leg.walkKm > 0.05 ? ['On foot', `${(leg.walkKm * 0.621371).toFixed(2)} mi`] : null,
  ]);
  if (leg.steps.length > 1) {
    const ol = el('ol', 'tip-steps');
    leg.steps.forEach((s, k) => ol.append(el('li', k === part ? 'is-here' : undefined, s)));
    root.append(ol);
  } else if (trip.parts[part]?.indoor) {
    root.append(el('p', 'tip-note', leg.steps[0]?.replace(/^Walk to [^:]+:\s*/, '') ?? 'Indoor walk'));
  }
  if (leg.reason && !/^(Walkable|Indoor walk)$/.test(leg.reason)) root.append(el('p', 'tip-note', leg.reason));
  if (leg.late) root.append(el('p', 'tip-warn', 'Tight: you may be a few minutes late.'));
  return root;
}

/** A stop marker: what you're doing there, and when. */
export function stopTip(world: World, stops: RouteStop[], t: T, hotelId?: string): HTMLElement {
  const place = world.places.get(stops[0]!.placeId);
  const nums = stops.map((s) => s.n).join(' & ');
  const root = sign(`Stop ${nums}${stops[0]!.placeId === hotelId ? ' · your hotel' : ''}`, place?.name ?? stops[0]!.placeId, { chip: nums, chipClass: 'stop' });
  const ul = el('ul', 'tip-agenda');
  for (const s of stops) {
    for (const e of s.entries) {
      const li = el('li');
      li.append(el('time', undefined, t(e.start)));
      const body = el('span');
      if (e.code) body.append(el('b', undefined, `${e.code} `));
      body.append(document.createTextNode(e.label.length > 70 ? `${e.label.slice(0, 68)}…` : e.label));
      li.append(body);
      ul.append(li);
    }
  }
  root.append(ul);
  return root;
}

const ROLE: Record<string, string> = {
  'venue-hotel': 'Session venue · hotel',
  venue: 'Session venue · no rooms',
  hotel: 'Campus hotel · rooms only',
};

/** A campus venue or hotel (its number badge or footprint). */
export function placeTip(world: World, p: Place, hotelId?: string): HTMLElement {
  const isVenue = p.role !== 'hotel';
  const root = sign(`${isVenue ? 'Venue' : 'Hotel'} ${p.officialNumber ?? ''}${p.id === hotelId ? ' · your hotel' : ''}`, p.name, {
    chip: String(p.officialNumber ?? ''),
    chipClass: isVenue ? 'venue' : 'hotel',
  });
  const station = p.nearestMonorailStationId ? world.monorailStations.find((s) => s.id === p.nearestMonorailStationId) : undefined;
  const walk = station ? routedPath(world, 'walk', p.id, station.id) : undefined;
  rows(root, [
    ['Type', ROLE[p.role ?? ''] ?? 'Place'],
    ['Shuttle', p.shuttleStop ? 're:Invent shuttle stop' : 'None: walk, monorail or cab'],
    station ? ['Monorail', `${station.name}${walk ? ` · ${Math.round((walk.km * 60) / world.logistics.walking.speedKmh)} min walk` : ''}`] : null,
  ]);
  return root;
}

export function stationTip(world: World, s: Stop): HTMLElement {
  const root = sign('Monorail station', s.name, { swatch: 'monorail' });
  const serves = s.serves.map((id) => world.places.get(id)?.name).filter(Boolean) as string[];
  rows(root, [
    ['Fare', 'Free with your re:Invent badge'],
    serves.length ? ['Near', serves.slice(0, 4).join(', ')] : null,
  ]);
  return root;
}

export function lineTip(world: World, date: string): HTMLElement {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  const h = world.logistics.monorail.hours[String(wd)];
  const fmt = (hm: string) => {
    const [hh, mm] = hm.split(':').map(Number) as [number, number];
    return `${((hh + 11) % 12) + 1}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${hh < 12 ? 'AM' : 'PM'}`;
  };
  const root = sign('Transit line', 'Las Vegas Monorail', { swatch: 'monorail' });
  rows(root, [
    ['Fare', 'Free with your re:Invent badge'],
    h ? ['Today', `${fmt(h.open)} to ${fmt(h.close)}`] : null,
    ['Every', `about ${world.logistics.monorail.headwayMin} min`],
  ]);
  return root;
}
