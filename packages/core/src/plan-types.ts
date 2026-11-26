import type { Leg, TravelPrefs } from './travel';
import type { Tier } from './scoring';

/** Something with a fixed time and place the plan must respect: a meeting, dinner, re:Play, a flight. */
export type Commitment = {
  id: string;
  title: string;
  start: number;
  end: number;
  placeId: string;
  /**
   * Where inside the property: a venue, restaurant, ballroom or room number ("Rooftop Bar",
   * "Room 4201"). A property alone isn't enough to find an event: each one is a small city.
   */
  room?: string;
  kind: 'meeting' | 'event' | 'party' | 'flight' | 'other';
  note?: string;
  /** Options for the same slot share a group, e.g. several evening events signed up for at once (see `commitments.ts`). */
  group?: string;
  /** An option waiting on the side: not planned until the attendee switches to it. */
  standby?: boolean;
};

export type KeynoteMode = 'in-person' | 'virtual' | 'skip';

export type PlanRequest = {
  days: string[];
  hotelId: string;
  /** Earliest session start, local HH:MM. */
  dayStart: string;
  /** Latest session end, local HH:MM. */
  dayEnd: string;
  maxSessionsPerDay: number;
  lunch: boolean;
  lunchMinutes: number;
  breakfast: boolean;
  keynotes: KeynoteMode;
  /** Per-keynote exceptions to `keynotes`, keyed by program block id (e.g. skip one you don't care about). */
  keynoteOverrides?: Record<string, KeynoteMode>;
  /** Must-see sessions: hard constraints placed first (another repeat is used if they clash). */
  anchors: string[];
  /** Sessions to keep as re:Invent favorites without planning them (e.g. one that clashes but interests you). */
  extraFavorites?: string[];
  /** Sessions the attendee holds a reservation for: locked. */
  reserved: string[];
  commitments: Commitment[];
  /**
   * Sessions the attendee holds (a reserved seat or a must-see) but has set aside, because
   * something that clashes with them is their pick. They aren't planned or routed to; the seat
   * and the favorite stay. See `picks.ts`.
   */
  sidelined?: string[];
  /** Sessions the attendee removed. */
  banned: string[];
  travel: TravelPrefs;
  /** Objective penalty per venue change. */
  hopPenalty: number;
  /** Objective penalty per travel minute. */
  travelWeight: number;
  /** Add format/seat-based arrive-early buffers. */
  queueBuffers: boolean;
};

export const defaultPlanRequest = (partial: Partial<PlanRequest> & Pick<PlanRequest, 'days' | 'hotelId'>): PlanRequest => ({
  dayStart: '08:00',
  dayEnd: '17:30',
  maxSessionsPerDay: 5,
  lunch: true,
  lunchMinutes: 30,
  breakfast: true,
  keynotes: 'virtual',
  anchors: [],
  reserved: [],
  commitments: [],
  banned: [],
  travel: { maxWalkMin: 20, mobility: 'none', sameVenueMin: 8 },
  hopPenalty: 1.2,
  travelWeight: 0.06,
  queueBuffers: true,
  ...partial,
});

export type PlanBOption = {
  sessionId: string;
  /** Why it's a good backup ("Repeat of this session", "Walk-up · 6 min walk"). */
  reason: string;
  travelMinutes: number;
  value: number;
  isRepeat: boolean;
};

export type SessionItem = {
  kind: 'session';
  id: string;
  sessionId: string;
  start: number;
  end: number;
  placeId: string;
  tier: Tier;
  score: number;
  reasons: string[];
  anchor: boolean;
  reserved: boolean;
  /** When to be at the door (includes the queue buffer). */
  arriveBy: number;
  planB: PlanBOption[];
  /** Same content at another time, for "also repeats Thu 2pm". */
  otherInstances: string[];
};

export type TravelItem = {
  kind: 'travel';
  id: string;
  start: number;
  end: number;
  leaveBy: number;
  arriveBy: number;
  leg: Leg;
  steps: number;
};

export type CommitmentItem = {
  kind: 'commitment';
  id: string;
  commitmentId: string;
  title: string;
  start: number;
  end: number;
  placeId: string;
  commitmentKind: Commitment['kind'];
};

export type ProgramItem = {
  kind: 'program';
  id: string;
  blockId: string;
  programKind: string;
  title: string;
  start: number;
  end: number;
  /** Null for "watch wherever you are". */
  placeId: string | null;
  virtual: boolean;
};

export type MealItem = {
  kind: 'meal';
  id: string;
  meal: 'breakfast' | 'lunch';
  start: number;
  end: number;
  placeId: string;
  /** Grab-and-go boxed lunch because the day is too packed to sit down. */
  boxed: boolean;
};

export type HotelItem = { kind: 'hotel'; id: string; at: 'leave' | 'return'; time: number; start: number; end: number; placeId: string };

export type PlanItem = SessionItem | TravelItem | CommitmentItem | ProgramItem | MealItem | HotelItem;

export type Conflict = {
  kind: 'anchor-clash' | 'commitment-overlap' | 'late-connection' | 'unknown-session';
  message: string;
  /** Session ids, or `cm:<commitment id>`. */
  ids: string[];
  /** The day it's on. */
  date?: string;
  /** When two fixed items clashed: the one the plan routes to, and the one it left out. */
  kept?: string;
  dropped?: string;
};

export type DayStats = { sessions: number; walkKm: number; steps: number; travelMin: number; venues: string[]; cabLegs: number };

export type DayPlan = {
  date: string;
  items: PlanItem[];
  stats: DayStats;
  warnings: string[];
};

export type WeekPlan = {
  generatedAt: number;
  request: PlanRequest;
  days: DayPlan[];
  conflicts: Conflict[];
  /** Anchor id → the instance actually scheduled (when a repeat was used). */
  anchorMoves: Record<string, string>;
  /** Recorded sessions you care about that didn't fit: watch them later. */
  watchLater: string[];
  totals: { sessions: number; walkKm: number; steps: number };
};
