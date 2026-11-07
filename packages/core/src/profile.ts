/**
 * The attendee profile the planner scores against. Produced by the LLM from a resume or
 * description when Bedrock is available, or by keyword extraction plus the attendee picking
 * tags when it is not. Only this derived profile is persisted, never the raw resume.
 */
export type Seniority = 'junior' | 'mid' | 'senior' | 'principal' | 'executive';

export type Profile = {
  /** One or two sentences, shown back to the attendee ("Here's who we think you are"). */
  summary: string;
  /** Catalog `roles` vocabulary where possible, e.g. "Developer / Engineer". */
  roles: string[];
  seniority: Seniority;
  /** Preferred numeric levels, e.g. [300, 400]. */
  levels: number[];
  /** AWS service names as they appear in catalog `services`. */
  services: string[];
  /** Catalog `topics` vocabulary. */
  topics: string[];
  /** Catalog `areasOfInterest` vocabulary. */
  areasOfInterest: string[];
  /** Catalog `industries` vocabulary. */
  industries: string[];
  /** Free-text goals for the week, used by the LLM rerank and explanations. */
  goals: string[];
  /** Topics or services to avoid. */
  excludes: string[];
  /** 0 = deepen what I already use, 1 = explore new areas. */
  explore: number;
  /** 0 = prefer lectures, 1 = prefer hands-on formats. */
  handsOn: number;
};

export const emptyProfile = (): Profile => ({
  summary: '',
  roles: [],
  seniority: 'mid',
  levels: [200, 300],
  services: [],
  topics: [],
  areasOfInterest: [],
  industries: [],
  goals: [],
  excludes: [],
  explore: 0.3,
  handsOn: 0.5,
});
