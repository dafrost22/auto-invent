import { tool } from '@strands-agents/sdk';
import { z } from 'zod';
import {
  PlanContext,
  activeCommitments,
  alternativesFor,
  commitmentRef,
  diffWeeks,
  fixedChangeDays,
  optionGroup,
  whereOf,
  withRoom,
  pickFixed,
  replanFrom,
  restoreOrphans,
  sameFixedItems,
  insertCommitment,
  mergeOptions,
  sameCommitment,
  removeCommitment,
  findMeetingSlot,
  formatTime,
  localDate,
  planLeg,
  roundTo5,
  toPersonalTimeString,
  planWeek,
  replanDay,
  scoreCatalog,
  whatNow,
  zonedToEpoch,
  type Catalog,
  type Commitment,
  type PlanItem,
  type PlanRequest,
  type Profile,
  type Proposal,
  type WeekPlan,
  type World,
} from '@auto-invent/core';

/** Everything one agent turn can see: the clock, where the attendee is, and their saved plan. */
export type TurnContext = {
  now: number;
  here: string;
  day: string;
  world: World;
  ctx: PlanContext;
  catalog: Catalog;
  week: WeekPlan;
  profile: Profile;
  request: PlanRequest;
  hints?: Record<string, { score: number; why: string }>;
  /** Plan changes the agent proposed this turn; the attendee approves them in the app. */
  proposals: Proposal[];
  /** Sessions the agent suggests reserving; the app shows a Reserve button for each, which asks the attendee to confirm. */
  reservations: string[];
};

const DAYS = ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'] as const;

/**
 * The concierge's tools. Read tools answer from the saved plan and catalog. Change tools never
 * change anything: they compute a proposal (new plan + diff) that the attendee reviews and applies.
 * There is deliberately no tool that reserves seats: reserving is always the attendee's own confirmed action.
 */
export function plannerTools(turn: () => TurnContext) {
  const t = () => turn();
  const time = (ms: number) => formatTime(ms, t().world.tz);
  const place = (id: string | null | undefined) => (id ? t().world.places.get(id)?.name ?? id : 'wherever you are');
  const checkPlace = (id: string) => {
    if (!t().world.places.has(id)) throw new Error(`Unknown place id "${id}". Call list_places for valid ids.`);
    return id;
  };
  const title = (id: string) => t().catalog.byId.get(id)?.title ?? id;

  const propose = (p: Proposal): string => {
    // A proposal that changes nothing would be an empty card with a promising title. Say so instead.
    if (p.request && !p.profile && sameFixedItems(p.request, t().request) && fixedChangeDays(t().request, p.request, t().catalog, t().world.tz) !== null) {
      return 'No change: everything in that request is already on the plan exactly as described, so nothing was proposed. Call get_day_plan and tell the attendee what is there.';
    }
    t().proposals.push(p);
    const { added, dropped, kept } = p.diff;
    return [
      `Proposal ready for the attendee to review: "${p.title}".`,
      added.length ? `Adds: ${added.map(title).join('; ')}.` : 'Adds no sessions.',
      dropped.length ? `Drops: ${dropped.map(title).join('; ')}.` : 'Drops no sessions.',
      `Keeps ${kept.length}.`,
      p.detail ?? '',
      ...p.week.conflicts.slice(-2).map((c) => `Conflict: ${c.message}`),
    ]
      .filter(Boolean)
      .join(' ');
  };

  const commitmentFrom = (
    o: { title: string; date: string; start: string; end?: string | undefined; placeId: string; room?: string | undefined; kind: 'meeting' | 'event' | 'party' | 'other' },
    n = 0,
  ): Commitment => {
    const tz = t().world.tz;
    const s = zonedToEpoch(o.date, o.start, tz);
    let e = o.end ? zonedToEpoch(o.date, o.end, tz) : s + (o.kind === 'meeting' ? 45 : 90) * 60_000;
    if (e <= s) e += 24 * 60 * 60_000; // an end after midnight
    return withRoom<Commitment>({ id: `c-${Date.now().toString(36)}${n ? `-${n}` : ''}`, title: o.title, start: s, end: e, placeId: checkPlace(o.placeId), kind: o.kind === 'other' ? ('event' as const) : o.kind }, o.room);
  };

  const rebuild = (request: PlanRequest, profile: Profile) => {
    const { world, catalog, hints } = t();
    const scores = scoreCatalog(catalog.sessions, profile, {
      pinned: new Set(request.anchors),
      banned: new Set(request.banned),
      ...(hints ? { llm: hints } : {}),
    });
    const ctx = new PlanContext(world, catalog, scores, request);
    // A change to the fixed items (an event added, a pick switched) re-plans only its own day.
    return profile === t().profile ? replanFrom(ctx, t().week, t().request) : planWeek(ctx);
  };

  /** Where an event is: the venue or room inside its property, and a nudge when nobody has said which. */
  const where = (commitmentId: string, placeId: string | null): string => {
    const c = t().request.commitments.find((x) => x.id === commitmentId);
    return c?.room ? whereOf(c, place(placeId)) : `${place(placeId)} (venue or room not set)`;
  };

  /** What else the attendee has for a planned item's slot: the plan routes to the pick, the rest wait beside it. */
  const instead = (pick: { ref: string; start: number; end: number }): string => {
    const alts = alternativesFor(t().request, t().week, t().catalog, pick);
    return alts.length
      ? `; this is the pick for its slot. Also held for this time (switch with propose_choose_option): ${alts
          .map((a) => `[${a.id}] ${a.title} ${time(a.start)}–${time(a.end)} @ ${a.kind === 'commitment' ? where(a.id, a.placeId) : whereOf(a, place(a.placeId))}${a.reserved ? ' (reserved seat)' : ''}`)
          .join('; ')}`
      : '';
  };

  const describe = (i: PlanItem): string => {
    switch (i.kind) {
      case 'session':
        return `${time(i.start)}–${time(i.end)} [${i.sessionId}] ${title(i.sessionId)} @ ${place(i.placeId)}${i.anchor ? ' (must-see)' : ''}${i.reserved ? ' (reserved)' : ''}${i.planB.length ? `; Plan B: ${i.planB.map((b) => b.sessionId).join(', ')}` : ''}${instead({ ref: i.sessionId, start: i.start, end: i.end })}`;
      case 'travel':
        return `${time(i.leaveBy)} leave for ${place(i.leg.to)} by ${i.leg.mode} (~${Math.round(i.leg.minutes)} min)${i.leg.mode === 'cab' ? `: ${i.leg.reason}` : ''}`;
      case 'meal':
        return `${time(i.start)} ${i.boxed ? 'boxed lunch' : i.meal} @ ${place(i.placeId)}`;
      case 'commitment':
        return `${time(i.start)}–${time(i.end)} [${i.commitmentId}] ${i.title} @ ${where(i.commitmentId, i.placeId)} (fixed)${instead({ ref: commitmentRef(i.commitmentId), start: i.start, end: i.end })}`;
      case 'program':
        return `${time(i.start)}–${time(i.end)} ${i.title}`;
      case 'hotel':
        return `${time(i.time)} ${i.at === 'leave' ? 'leave' : 'back at'} ${place(i.placeId)}`;
    }
  };

  return [
    tool({
      name: 'list_places',
      description: 'Official re:Invent 2026 venues and campus hotels (with official map numbers), plus the airport and the re:Play grounds. Use these ids in other tools.',
      inputSchema: z.object({}),
      callback: () =>
        [...t().world.places.values()]
          .map((p) => `${p.id}: ${p.name}${p.officialNumber ? ` (#${p.officialNumber}, ${p.role})` : ''}`)
          .join('\n'),
    }),

    tool({
      name: 'get_day_plan',
      description: "The attendee's current plan for one day: sessions (with ids), travel legs with leave-by times, meals, fixed commitments and Plan Bs.",
      inputSchema: z.object({ date: z.enum(DAYS).describe('YYYY-MM-DD') }),
      callback: ({ date }) => {
        const d = t().week.days.find((x) => x.date === date);
        if (!d) return `No plan for ${date}. Planned days: ${t().week.days.map((x) => x.date).join(', ')}.`;
        return [...d.items.map(describe), `Walking ~${d.stats.walkKm} km, ~${d.stats.steps} steps.`, ...d.warnings].join('\n');
      },
    }),

    tool({
      name: 'what_now',
      description: "Rank what's worth doing right now from where the attendee is, while still making their next fixed item.",
      inputSchema: z.object({ placeId: z.string().optional().describe('Where the attendee is, if they said; defaults to their current place') }),
      callback: ({ placeId }) => {
        const opts = whatNow(t().ctx, t().week, t().now, placeId ? checkPlace(placeId) : t().here);
        return opts
          .map((o) => `${time(o.start)} ${o.title}${o.sessionId ? ` [${o.sessionId}]` : ''}${o.placeId ? ` @ ${place(o.placeId)}` : ''}${o.leg ? ` (${Math.round(o.leg.minutes)} min ${o.leg.mode})` : ''}: ${o.reason}`)
          .join('\n');
      },
    }),

    tool({
      name: 'plan_b',
      description: 'Backups for a planned session that fit the same slot: repeats, walk-ups, and nearby relevant sessions.',
      inputSchema: z.object({ sessionId: z.string() }),
      callback: ({ sessionId }) => {
        const item = t().week.days.flatMap((d) => d.items).find((i) => i.kind === 'session' && i.sessionId === sessionId);
        if (!item || item.kind !== 'session') return `${sessionId} isn't in the plan.`;
        return item.planB.length ? item.planB.map((b) => `[${b.sessionId}] ${title(b.sessionId)}: ${b.reason}`).join('\n') : 'No backups fit this slot.';
      },
    }),

    tool({
      name: 'travel',
      description: 'How to get between two campus places: walk, re:Invent shuttle, monorail (free with badge), or a cab only when truly necessary. Times are estimates.',
      inputSchema: z.object({ from: z.string(), to: z.string(), date: z.enum(DAYS).optional(), time: z.string().optional().describe('HH:MM local') }),
      callback: ({ from, to, date, time: hhmm }) => {
        const at = date && hhmm ? zonedToEpoch(date, hhmm, t().world.tz) : t().now;
        const leg = planLeg(t().world, checkPlace(from), checkPlace(to), at, t().request.travel);
        return `${leg.mode}, about ${Math.round(leg.minutes)} min. ${leg.reason}. ${leg.steps.join('. ')}. Alternatives: ${leg.alternatives.map((a) => `${a.mode} ${a.minutes} min`).join(', ') || 'none'}.`;
      },
    }),

    tool({
      name: 'search_sessions',
      description: 'Search the session catalog by words in the title, code, speakers or tags. Results are ranked by fit for this attendee.',
      inputSchema: z.object({ query: z.string(), date: z.enum(DAYS).optional(), limit: z.number().int().min(1).max(20).default(8) }),
      callback: ({ query, date, limit }) => {
        const q = query.toLowerCase();
        const scores = t().ctx.scores;
        const hits = t()
          .catalog.sessions.filter((s) => !s.allDay && (!date || s.date === date))
          .filter((s) => `${s.title} ${s.code} ${s.speakers.join(' ')} ${Object.values(s.tags).flat().join(' ')}`.toLowerCase().includes(q))
          .sort((a, b) => (scores.get(b.id)?.score ?? 0) - (scores.get(a.id)?.score ?? 0))
          .slice(0, limit);
        return hits.length
          ? hits.map((s) => `[${s.id}] ${s.title} (${s.type}, ${s.levelLabel}) ${s.date} ${time(s.start)} @ ${place(s.venueId)}; fit ${scores.get(s.id)?.tier ?? 'n/a'}`).join('\n')
          : 'No matching sessions.';
      },
    }),

    tool({
      name: 'explain_session',
      description: 'Why a session ranks the way it does for this attendee.',
      inputSchema: z.object({ sessionId: z.string() }),
      callback: ({ sessionId }) => {
        const s = t().catalog.byId.get(sessionId);
        const sc = t().ctx.scores.get(sessionId);
        if (!s) return `Unknown session ${sessionId}.`;
        return `${s.title} (${s.code}), ${s.type}, ${s.levelLabel}, ${place(s.venueId)} ${s.date} ${time(s.start)}. Tier ${sc?.tier}, score ${sc?.score.toFixed(2)}. ${sc?.reasons.join('; ')}. ${s.abstract.slice(0, 400)}`;
      },
    }),

    tool({
      name: 'api_time',
      description:
        'Converts a local Las Vegas date and time to the exact value the re:Invent Events API expects for personal time (Las Vegas wall-clock time, "YYYY-MM-DDTHH:MM:SS", no suffix, on a 5-minute boundary). Use it for the Events MCP ___CreatePersonalTime start and end. A block must last at least 10 minutes and cannot cross midnight: end it at 23:55 and add a second block from 00:00.',
      inputSchema: z.object({ date: z.enum(DAYS), time: z.string().describe('HH:MM local'), round: z.enum(['down', 'up']).default('down') }),
      callback: ({ date, time: hhmm, round }) => toPersonalTimeString(roundTo5(zonedToEpoch(date, hhmm, t().world.tz), round === 'up' ? 'ceil' : 'floor'), t().world.tz),
    }),

    tool({
      name: 'suggest_reservation',
      description: 'Suggest that the attendee reserve a seat in a session. You cannot reserve; this shows them a Reserve button, which asks them to confirm.',
      inputSchema: z.object({ sessionId: z.string() }),
      callback: ({ sessionId }) => {
        const s = t().catalog.byId.get(sessionId);
        if (!s) return `Unknown session ${sessionId}.`;
        if (!s.reservable || s.seat === 'walkUp') return `${s.title} doesn't take reservations; it's walk-up.`;
        t().reservations.push(sessionId);
        return `The attendee will see a Reserve button for “${s.title}”, which asks them to confirm.`;
      },
    }),

    tool({
      name: 'find_meeting_slots',
      description: 'Rank time windows on a day for a meeting, by what each would displace in the plan plus travel. Fixed items are never moved.',
      inputSchema: z.object({
        date: z.enum(DAYS),
        durationMin: z.number().int().min(10).max(240),
        from: z.string().default('08:00'),
        to: z.string().default('18:00'),
        placeId: z.string().optional(),
      }),
      callback: ({ date, durationMin, from, to, placeId }) => {
        const tz = t().world.tz;
        const slots = findMeetingSlot(t().ctx, t().week, {
          date,
          durationMin,
          from: zonedToEpoch(date, from, tz),
          to: zonedToEpoch(date, to, tz),
          ...(placeId ? { placeId: checkPlace(placeId) } : {}),
        });
        return slots.map((s) => `${time(s.start)}–${time(s.end)} at ${place(s.placeId)} [${s.placeId}]: ${s.explanation}`).join('\n') || 'Nothing fits.';
      },
    }),

    tool({
      name: 'propose_add_commitment',
      description:
        'Propose adding a fixed commitment (meeting, dinner, party, sponsored event) with a place; the day is re-planned around it, including travel there and back. An event or party that overlaps one already planned is added as another option for that slot (the planned one stays the main pick). The attendee approves it in the app.',
      inputSchema: z.object({
        title: z.string(),
        date: z.enum(DAYS),
        start: z.string().describe('HH:MM 24h local'),
        end: z.string().optional().describe('HH:MM 24h local; defaults to 45 min for meetings, 90 min otherwise'),
        placeId: z.string().describe('The property (a venue or hotel id from list_places)'),
        room: z.string().optional().describe('Where inside the property: the venue, restaurant, ballroom or room number, e.g. "Rooftop Bar" or "Room 4201". Leave out if the attendee didn\'t say'),
        kind: z.enum(['meeting', 'event', 'party', 'other']).default('meeting'),
      }),
      callback: ({ title: ttl, date, start, end, placeId, room, kind }) => {
        const c = commitmentFrom({ title: ttl, date, start, end, placeId, room, kind });
        const already = sameCommitment(t().request.commitments, c);
        if (already) return `“${already.title}” is already on the plan [${already.id}], ${time(already.start)}–${time(already.end)} at ${place(already.placeId)}. Nothing to add.`;
        const { commitments, optionOf } = insertCommitment(t().request.commitments, c);
        const request = { ...t().request, commitments };
        const week = rebuild(request, t().profile);
        return optionOf
          ? propose({ title: `Add “${ttl}” as another option to “${optionOf.title}”`, detail: `“${optionOf.title}” stays the main pick; switching is one tap.`, week, diff: diffWeeks(t().week, week), request })
          : propose({ title: `Add “${ttl}” at ${whereOf(c, place(placeId))}`, week, diff: diffWeeks(t().week, week), request });
      },
    }),

    tool({
      name: 'propose_event_options',
      description:
        'Propose several events the attendee is signed up for in the same slot (e.g. three evening receptions) as options: one main pick the plan routes to, the others one tap away. Include events already on the plan by their title and time; they are reused, not copied. Use this instead of adding overlapping events one by one.',
      inputSchema: z.object({
        options: z
          .array(
            z.object({
              title: z.string(),
              date: z.enum(DAYS),
              start: z.string().describe('HH:MM 24h local'),
              end: z.string().optional().describe('HH:MM 24h local; defaults to 90 min'),
              placeId: z.string().describe('The property (a venue or hotel id from list_places)'),
              room: z.string().optional().describe('Where inside the property: the venue, restaurant, ballroom or room number, e.g. "Rooftop Bar" or "Room 4201". Leave out if the attendee didn\'t say'),
              kind: z.enum(['event', 'party']).default('event'),
            }),
          )
          .min(2)
          .max(6),
        main: z.number().int().min(0).default(0).describe('Index of the main pick in options'),
      }),
      callback: ({ options, main }) => {
        // Events already on the plan are reused, not copied.
        const commitments = mergeOptions(t().request.commitments, options.map((o, n) => commitmentFrom(o, n)), Math.min(main, options.length - 1));
        const request = { ...t().request, commitments };
        const week = rebuild(request, t().profile);
        const pick = activeCommitments(commitments).find((c) => sameCommitment([c], commitmentFrom(options[Math.min(main, options.length - 1)]!)));
        const slot = pick ? optionGroup(commitments, pick.id) : [];
        if (!pick || slot.length < 2) return 'Those came out as one event, not several: give each option its own title, time and place. Nothing was proposed.';
        return propose({
          title: `${slot.length} options for one slot, with “${pick.title}” as the main pick`,
          detail: `Also held for that time: ${slot.filter((c) => c.id !== pick.id).map((c) => `“${c.title}”`).join(', ')}. Each is one tap away in the Day view.`,
          week,
          diff: diffWeeks(t().week, week),
          request,
        });
      },
    }),

    tool({
      name: 'propose_choose_option',
      description:
        'Propose making one of several clashing items the pick for its slot: another evening option, a commitment that clashes with a reserved session, or the session itself (ids shown as "Also held for this time: [id] …" in get_day_plan). The plan and its travel re-route to the pick; whatever it clashes with is set aside, never cancelled or removed.',
      inputSchema: z.object({ id: z.string().describe('A commitment id or a session id') }),
      callback: ({ id }) => {
        const c = t().request.commitments.find((x) => x.id === id);
        const s = c ? undefined : t().catalog.byId.get(id);
        if (!c && !s) return `Unknown id ${id}. Call get_day_plan for ids.`;
        const picked = pickFixed(t().request, t().week, t().catalog, c ? commitmentRef(c.id) : id);
        const week = rebuild(picked, t().profile);
        return propose({ title: `Go to “${c ? c.title : s!.title}” instead`, detail: 'What it clashes with stays on your list, one switch away.', week, diff: diffWeeks(t().week, week), request: picked });
      },
    }),

    tool({
      name: 'propose_event_venue',
      description:
        "Propose setting where inside its property an event is: the venue, restaurant, ballroom or room number (\"Rooftop Bar\", \"Room 4201\"). Use it when get_day_plan shows \"venue or room not set\" and the attendee tells you, or to correct one. Ids from get_day_plan.",
      inputSchema: z.object({ commitmentId: z.string(), room: z.string().describe('The venue or room; empty to clear it') }),
      callback: ({ commitmentId, room }) => {
        const c = t().request.commitments.find((x) => x.id === commitmentId);
        if (!c) return `Unknown commitment ${commitmentId}. Call get_day_plan for ids.`;
        const request = { ...t().request, commitments: t().request.commitments.map((x) => (x.id === commitmentId ? withRoom(x, room) : x)) };
        const next = request.commitments.find((x) => x.id === commitmentId)!;
        const week = rebuild(request, t().profile);
        return propose({ title: next.room ? `“${c.title}” is at ${whereOf(next, place(c.placeId))}` : `Clear the venue for “${c.title}”`, week, diff: diffWeeks(t().week, week), request });
      },
    }),

    tool({
      name: 'propose_remove_commitment',
      description: "Propose removing a commitment or one of a slot's options (ids from get_day_plan). Removing a pick hands the slot to what was set aside for it.",
      inputSchema: z.object({ commitmentId: z.string() }),
      callback: ({ commitmentId }) => {
        const c = t().request.commitments.find((x) => x.id === commitmentId);
        if (!c) return `Unknown commitment ${commitmentId}. Call get_day_plan for ids.`;
        const request = restoreOrphans({ ...t().request, commitments: removeCommitment(t().request.commitments, commitmentId) }, t().catalog);
        const week = rebuild(request, t().profile);
        return propose({ title: `Remove “${c.title}”`, week, diff: diffWeeks(t().week, week), request });
      },
    }),

    tool({
      name: 'propose_running_late',
      description: "Propose re-solving the rest of today because the attendee is running late; they'll be free after the given minutes, from where they are.",
      inputSchema: z.object({ minutes: z.number().int().min(1).max(240), placeId: z.string().optional() }),
      callback: ({ minutes, placeId }) => {
        const date = localDate(t().now, t().world.tz);
        const r = replanDay(t().ctx, t().week, date, { time: t().now + minutes * 60_000, place: placeId ? checkPlace(placeId) : t().here });
        return propose({ title: `Running ${minutes} min late`, detail: 'Re-solved the rest of today from where you are.', week: r.week, diff: r.diff });
      },
    }),

    tool({
      name: 'propose_replace_session',
      description: "Propose replacing a planned session (it's full, or the attendee doesn't want it). Today re-solves from now; other days re-plan.",
      inputSchema: z.object({ sessionId: z.string(), reason: z.enum(['full', 'not-interested']).default('full') }),
      callback: ({ sessionId, reason }) => {
        const s = t().catalog.byId.get(sessionId);
        if (!s) return `Unknown session ${sessionId}.`;
        const request = { ...t().request, banned: [...t().request.banned, sessionId], anchors: t().request.anchors.filter((a) => a !== sessionId) };
        const today = localDate(t().now, t().world.tz);
        if (s.date === today) {
          const ctx = new PlanContext(t().world, t().catalog, t().ctx.scores, request);
          const r = replanDay(ctx, t().week, today, { time: t().now, place: t().here }, { ban: [sessionId] });
          return propose({ title: `Replace “${s.title}”`, detail: reason === 'full' ? 'It’s full; swapped in the best backup.' : undefined, week: r.week, diff: r.diff, request } as Proposal);
        }
        const week = rebuild(request, t().profile);
        return propose({ title: `Remove “${s.title}”`, week, diff: diffWeeks(t().week, week), request });
      },
    }),

    tool({
      name: 'propose_must_see',
      description: 'Propose making a session a must-see (placed first; its repeats are tried if it clashes), or removing that.',
      inputSchema: z.object({ sessionId: z.string(), add: z.boolean().default(true) }),
      callback: ({ sessionId, add }) => {
        if (!t().catalog.byId.has(sessionId)) return `Unknown session ${sessionId}.`;
        const anchors = add ? [...new Set([...t().request.anchors, sessionId])] : t().request.anchors.filter((a) => a !== sessionId);
        const request = { ...t().request, anchors };
        const week = rebuild(request, t().profile);
        return propose({ title: `${add ? 'Must-see' : 'No longer a must-see'}: “${title(sessionId)}”`, week, diff: diffWeeks(t().week, week), request });
      },
    }),

    tool({
      name: 'propose_preferences',
      description:
        'Propose changing planning preferences: hands-on vs lectures, explore vs deepen, walking tolerance, minimum level, sessions per day, or topics to avoid. Re-plans the week.',
      inputSchema: z.object({
        handsOn: z.number().min(0).max(1).optional(),
        explore: z.number().min(0).max(1).optional(),
        maxWalkMin: z.number().int().min(5).max(40).optional(),
        minLevel: z.union([z.literal(100), z.literal(200), z.literal(300), z.literal(400), z.literal(500)]).optional(),
        maxSessionsPerDay: z.number().int().min(1).max(8).optional(),
        avoid: z.array(z.string()).optional().describe('Topics or services to avoid'),
      }),
      callback: (p) => {
        const profile: Profile = {
          ...t().profile,
          ...(p.handsOn !== undefined ? { handsOn: p.handsOn } : {}),
          ...(p.explore !== undefined ? { explore: p.explore } : {}),
          ...(p.minLevel !== undefined ? { levels: [100, 200, 300, 400, 500].filter((l) => l >= p.minLevel!) } : {}),
          ...(p.avoid ? { excludes: [...new Set([...t().profile.excludes, ...p.avoid])] } : {}),
        };
        const low = p.minLevel !== undefined ? t().catalog.sessions.filter((s) => s.level !== null && s.level < p.minLevel!).map((s) => s.id) : [];
        const request: PlanRequest = {
          ...t().request,
          ...(p.maxSessionsPerDay ? { maxSessionsPerDay: p.maxSessionsPerDay } : {}),
          ...(p.maxWalkMin ? { travel: { ...t().request.travel, maxWalkMin: p.maxWalkMin } } : {}),
          banned: [...new Set([...t().request.banned, ...low])],
        };
        const week = rebuild(request, profile);
        const what = Object.entries(p)
          .filter(([, v]) => v !== undefined)
          .map(([k]) => k)
          .join(', ');
        return propose({ title: `Update preferences (${what})`, week, diff: diffWeeks(t().week, week), request, profile });
      },
    }),
  ];
}
