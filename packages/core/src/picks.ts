import type { Catalog } from './catalog';
import { activeCommitments, chooseOption, otherOptions } from './commitments';
import type { Commitment, PlanRequest, WeekPlan } from './plan-types';

/**
 * Choosing between fixed items that clash. A week has things that can't both happen: a reserved
 * session and a partner briefing, a must-see and a customer meeting, three receptions on one
 * evening. The attendee keeps all of them and picks one: the plan (and its travel) routes to
 * the pick, and the rest wait beside it, one switch away.
 *
 * Nothing is given up by not being the pick. A set-aside session keeps its reserved seat and its
 * favorite; a set-aside commitment stays on the list.
 *
 * A fixed item is named by a ref: a session id, or `cm:<commitment id>`.
 */

export const commitmentRef = (id: string) => `cm:${id}`;
const isCommitment = (ref: string) => ref.startsWith('cm:');
const commitmentId = (ref: string) => ref.slice(3);

export type Alternative = {
  ref: string;
  kind: 'session' | 'commitment';
  /** The session id or commitment id. */
  id: string;
  title: string;
  start: number;
  end: number;
  placeId: string | null;
  /** Where inside the property: an event's venue or room, or a session's room. */
  room?: string;
  /** An option added for this slot, something set aside for the pick, or the loser of a clash nobody has decided yet. */
  source: 'option' | 'set-aside' | 'clash';
  reserved?: boolean;
  mustSee?: boolean;
};

type Span = { start: number; end: number };
const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

function describe(req: PlanRequest, catalog: Catalog, ref: string, source: Alternative['source']): Alternative | null {
  if (isCommitment(ref)) {
    const c = req.commitments.find((x) => x.id === commitmentId(ref));
    return c ? { ref, kind: 'commitment', id: c.id, title: c.title, start: c.start, end: c.end, placeId: c.placeId, source, ...(c.room ? { room: c.room } : {}) } : null;
  }
  const s = catalog.byId.get(ref);
  if (!s) return null;
  return {
    ref,
    kind: 'session',
    id: s.id,
    title: s.title,
    start: s.start,
    end: s.end,
    placeId: s.venueId,
    source,
    ...(s.room ? { room: s.room } : {}),
    ...(req.reserved.includes(s.id) ? { reserved: true } : {}),
    ...(req.anchors.includes(s.id) ? { mustSee: true } : {}),
  };
}

/** When a fixed item is, if it still exists. */
export function fixedSpan(req: PlanRequest, catalog: Catalog, ref: string): Span | null {
  const d = describe(req, catalog, ref, 'option');
  return d ? { start: d.start, end: d.end } : null;
}

/**
 * What else the attendee has for the slot `pick` is planned in: the options they added for it,
 * anything they set aside for it, and anything it won a clash against by default.
 */
export function alternativesFor(req: PlanRequest, week: WeekPlan | null, catalog: Catalog, pick: { ref: string } & Span): Alternative[] {
  const out = new Map<string, Alternative>();
  const add = (a: Alternative | null) => {
    if (a && a.ref !== pick.ref && !out.has(a.ref)) out.set(a.ref, a);
  };
  if (isCommitment(pick.ref)) {
    for (const c of otherOptions(req.commitments, commitmentId(pick.ref))) if (c.standby) add(describe(req, catalog, commitmentRef(c.id), 'option'));
  }
  for (const c of req.commitments) if (c.standby && !c.group && overlap(c, pick)) add(describe(req, catalog, commitmentRef(c.id), 'set-aside'));
  for (const id of req.sidelined ?? []) {
    const a = describe(req, catalog, id, 'set-aside');
    if (a && overlap(a, pick)) add(a);
  }
  for (const c of week?.conflicts ?? []) {
    // Plans saved before conflicts recorded a winner: the pick is planned, so the other id lost.
    const kept = c.kept ?? (c.ids.length === 2 && c.ids.includes(pick.ref) ? pick.ref : undefined);
    const dropped = c.dropped ?? (c.ids.length === 2 ? c.ids.find((x) => x !== pick.ref) : undefined);
    if (kept === pick.ref && dropped) add(describe(req, catalog, dropped, 'clash'));
    // A must-see that fits nowhere clashes with whatever is planned at its time.
    if (c.kind === 'anchor-clash' && c.ids.length === 1) {
      const a = describe(req, catalog, c.ids[0]!, 'clash');
      if (a && overlap(a, pick)) add(a);
    }
  }
  return [...out.values()].sort((a, b) => a.start - b.start || a.title.localeCompare(b.title));
}

const activate = (c: Commitment): Commitment => {
  const { standby: _standby, ...rest } = c;
  return rest;
};

/**
 * Brings back anything set aside that no longer clashes with a pick: when a briefing is removed,
 * the reserved session that gave way to it is planned again. Options the attendee grouped on
 * purpose stay as they are.
 */
export function restoreOrphans(req: PlanRequest, catalog: Catalog): PlanRequest {
  let commitments = req.commitments;
  let sidelined = [...(req.sidelined ?? [])];
  const fixed = (): Span[] => [
    ...activeCommitments(commitments),
    ...[...new Set([...req.reserved, ...req.anchors])]
      .filter((id) => !sidelined.includes(id))
      .map((id) => catalog.byId.get(id))
      .filter((s): s is NonNullable<typeof s> => !!s),
  ];
  for (const c of [...commitments].sort((a, b) => a.start - b.start)) {
    if (c.standby && !c.group && !fixed().some((f) => overlap(f, c))) commitments = commitments.map((x) => (x.id === c.id ? activate(x) : x));
  }
  for (const id of [...sidelined]) {
    const s = catalog.byId.get(id);
    if (!s || !fixed().some((f) => overlap(f, s))) sidelined = sidelined.filter((x) => x !== id);
  }
  return { ...req, commitments, sidelined };
}

/**
 * Makes `ref` the pick for its slot. Every other fixed item at that time is set aside: an option
 * in the same group, a clashing commitment, a reserved session or a must-see. The request that
 * comes back plans `ref` and routes travel to it.
 */
export function pickFixed(req: PlanRequest, week: WeekPlan | null, catalog: Catalog, ref: string): PlanRequest {
  const span = fixedSpan(req, catalog, ref);
  if (!span) return req;
  let commitments = req.commitments;
  const sidelined = new Set(req.sidelined ?? []);

  // 1. Bring the pick back.
  if (isCommitment(ref)) {
    const id = commitmentId(ref);
    commitments = commitments.find((c) => c.id === id)?.group ? chooseOption(commitments, id) : commitments.map((c) => (c.id === id ? activate(c) : c));
  } else {
    sidelined.delete(ref);
  }

  // 2. Set aside what it clashes with.
  commitments = commitments.map((c) => (commitmentRef(c.id) !== ref && !c.standby && overlap(c, span) ? { ...c, standby: true } : c));
  for (const id of new Set([...req.reserved, ...req.anchors, ...Object.values(week?.anchorMoves ?? {})])) {
    const s = catalog.byId.get(id);
    if (s && id !== ref && overlap(s, span)) sidelined.add(id);
  }

  // 3. Anything that was set aside for the old pick, and doesn't clash with the new one, comes back.
  return restoreOrphans({ ...req, commitments, sidelined: [...sidelined] }, catalog);
}
