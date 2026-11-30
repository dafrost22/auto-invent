import type { Commitment } from './plan-types';

/**
 * Options for one slot. An attendee is often signed up for several evening events at once
 * (receptions, parties, dinners). They share a `group`: one is the main pick the plan routes
 * to, and the others wait on the side (`standby`), one switch away. Only the main pick is
 * planned and travelled to; on the official schedule the others are written beside it, marked
 * as options. Nothing about the options is lost when switching.
 */

/** Kinds that become options for each other when they overlap. Meetings and flights stay fixed: a clash there is a real conflict. */
const OPTION_KINDS = new Set<Commitment['kind']>(['event', 'party']);

/** A venue or room as typed, tidied: one line, no stray punctuation at the ends, a sensible length. */
export function cleanRoom(room: string | null | undefined): string {
  return (room ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.\-–]+|[\s,;:\-–]+$/g, '')
    .slice(0, 80)
    .trim();
}

/** `c` with its venue or room set, or cleared when `room` is empty. */
export function withRoom<T extends { room?: string }>(c: T, room: string | null | undefined): T {
  const { room: _room, ...rest } = c;
  const clean = cleanRoom(room);
  return (clean ? { ...rest, room: clean } : rest) as T;
}

/** "Rooftop Bar, The Venetian": the spot first, then the property it's in. */
export function whereOf(c: { room?: string | undefined }, placeName: string): string {
  return c.room ? `${c.room}, ${placeName}` : placeName;
}

const byStart = (a: Commitment, b: Commitment) => a.start - b.start || a.title.localeCompare(b.title);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const FILLER = new Set(['the', 'a', 'an', 'at', 'in', 'on', 'of', 'with', 'and', 'for', 'to', 'by']);
const words = (s: string) => norm(s).split(' ').filter((w) => w && !FILLER.has(w));

/**
 * The commitment `c` already is, if any. People (and agents) restate events they've already
 * added, so the same name around the same time counts, and so does a shortened name at the
 * same place ("Welcome reception" for "Welcome reception in the Expo").
 *
 * The time and place alone never make two events the same: a property hosts many things at
 * once, and two parties that start at the same hour in the same hotel are two parties.
 */
export function sameCommitment(list: Commitment[], c: Pick<Commitment, 'title' | 'start' | 'placeId'>): Commitment | null {
  const want = words(c.title);
  return (
    list.find((x) => {
      if (Math.abs(x.start - c.start) > 60 * 60_000) return false;
      if (norm(x.title) === norm(c.title)) return true;
      if (x.placeId !== c.placeId) return false;
      const have = words(x.title);
      const [short, long] = want.length <= have.length ? [want, have] : [have, want];
      return short.length >= 2 && short.every((w) => long.includes(w));
    }) ?? null
  );
}

/**
 * Folds copies of the same commitment into one. A restated event can arrive twice (once as it
 * was, once inside a new group of options): the first keeps its id, and takes the copy's place
 * in the group.
 */
export function dedupeCommitments(list: Commitment[]): Commitment[] {
  const out: Commitment[] = [];
  for (const c of list) {
    const k = out.findIndex((x) => norm(x.title) === norm(c.title) && x.start === c.start && x.end === c.end && x.placeId === c.placeId);
    if (k < 0) {
      out.push(c);
      continue;
    }
    const first = out[k]!;
    if (!first.group && c.group) out[k] = { ...first, group: c.group, ...(c.standby ? { standby: true } : {}) };
  }
  return out;
}

/** The commitments the plan routes to: everything except options waiting on the side. */
export function activeCommitments(list: Commitment[]): Commitment[] {
  return list.filter((c) => !c.standby);
}

/** Every option in a commitment's group, main pick included, in start order. Empty when it has none. */
export function optionGroup(list: Commitment[], id: string): Commitment[] {
  const c = list.find((x) => x.id === id);
  if (!c?.group) return [];
  return list.filter((x) => x.group === c.group).sort(byStart);
}

/** The other options for the same slot as `id`, in start order. */
export function otherOptions(list: Commitment[], id: string): Commitment[] {
  return optionGroup(list, id).filter((x) => x.id !== id);
}

const active = (c: Commitment): Commitment => {
  const { standby: _standby, ...rest } = c;
  return rest;
};

const solo = (c: Commitment): Commitment => {
  const { standby: _standby, group: _group, ...rest } = c;
  return rest;
};

/** Makes `id` the main pick for its slot; the other options wait on the side. */
export function chooseOption(list: Commitment[], id: string): Commitment[] {
  const c = list.find((x) => x.id === id);
  if (!c) return list;
  return list.map((x) => {
    if (x.id === id) return active(x);
    if (c.group && x.group === c.group) return { ...x, standby: true };
    return x;
  });
}

/** Adds `c` as another option for the same slot as `toId`. `toId` stays the main pick unless `makeMain` is set. */
export function addOption(list: Commitment[], c: Commitment, toId: string, makeMain = false): Commitment[] {
  const target = list.find((x) => x.id === toId);
  if (!target) return [...list, c];
  const group = target.group ?? target.id;
  const next = [...list.map((x) => (x.id === toId ? { ...x, group } : x)), { ...c, group, standby: true }];
  return makeMain ? chooseOption(next, c.id) : next;
}

/**
 * Removes a commitment. If it was its slot's main pick, the earliest remaining option takes
 * over. An option left on its own becomes a plain commitment again.
 */
export function removeCommitment(list: Commitment[], id: string): Commitment[] {
  const c = list.find((x) => x.id === id);
  if (!c) return list;
  let rest = list.filter((x) => x.id !== id);
  if (!c.group) return rest;
  const mates = rest.filter((x) => x.group === c.group).sort(byStart);
  if (!c.standby && mates[0]) rest = chooseOption(rest, mates[0].id);
  if (mates.length === 1) rest = rest.map((x) => (x.id === mates[0]!.id ? solo(x) : x));
  return rest;
}

/** The planned event or party that `c` overlaps in time, if any. */
export function overlappingEvent(list: Commitment[], c: Pick<Commitment, 'start' | 'end' | 'kind'>): Commitment | null {
  if (!OPTION_KINDS.has(c.kind)) return null;
  return activeCommitments(list)
    .filter((x) => OPTION_KINDS.has(x.kind) && x.start < c.end && c.start < x.end)
    .sort(byStart)[0] ?? null;
}

/**
 * Adds a commitment the way an attendee means it: an event or party that overlaps one already
 * planned becomes another option for that slot (the planned one stays the main pick), since
 * both can't happen. Anything else is added as a fixed commitment.
 */
export function insertCommitment(list: Commitment[], c: Commitment): { commitments: Commitment[]; optionOf: Commitment | null } {
  const hit = overlappingEvent(list, c);
  return hit ? { commitments: addOption(list, c, hit.id), optionOf: hit } : { commitments: [...list, c], optionOf: null };
}

/**
 * Makes `options` one slot in `list`, with `options[main]` as the pick. Options already in the
 * list are reused rather than copied, and any options they already had join the slot too.
 */
export function mergeOptions(list: Commitment[], options: Commitment[], main = 0): Commitment[] {
  const resolved = options.map((o) => sameCommitment(list, o) ?? o);
  const pick = resolved[main] ?? resolved[0];
  const groups = new Set(resolved.map((c) => c.group).filter((g): g is string => !!g));
  const slot: Commitment[] = [];
  for (const c of [...resolved, ...list.filter((x) => x.group && groups.has(x.group))]) if (!slot.some((s) => s.id === c.id)) slot.push(c);
  const rest = list.filter((x) => !slot.some((s) => s.id === x.id));
  return [...rest, ...optionSet(slot, Math.max(0, slot.findIndex((s) => s.id === pick?.id)))];
}

/** Builds one slot from several options at once, with `main` (an index into `options`) as the pick. */
export function optionSet(options: Commitment[], main = 0): Commitment[] {
  if (options.length < 2) return options.map(solo);
  const group = options[main]?.id ?? options[0]!.id;
  return options.map((o, i) => (i === main ? { ...solo(o), group } : { ...solo(o), group, standby: true }));
}
