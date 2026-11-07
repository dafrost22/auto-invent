/**
 * Template-driven titles, abstracts and speakers. Everything is composed from the vocabulary in
 * vocab.ts; nothing is derived from real session text.
 */
import { type LeakIndex, normalizeText } from './guardrail';
import type { Rng, Weighted } from './rng';
import type { Speaker } from './types';
import { COMPANIES, FIRST_NAMES, LAST_NAMES, ROLE_PLURAL, SPEAKER_ROLES, type ObjectDef, type TrackDef, type Verb } from './vocab';

export type ContentContext = {
  track: TrackDef;
  type: string;
  /** 100, 200, 300 or 400. */
  level: number;
  /** Services in tag order; titles and abstracts mention the first one or two. */
  services: readonly string[];
  roles: readonly string[];
  industry?: string;
  /** Certification name, for exam prep sessions. */
  cert?: string;
};

type Composed = ContentContext & { object: string; verb: Verb };

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const joinAnd = (items: readonly string[]) =>
  items.length <= 1 ? (items[0] ?? '') : items.length === 2 ? `${items[0]} and ${items[1]}` : `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;

const QUALIFIERS = [
  'patterns and pitfalls',
  'a practical guide',
  'lessons from production',
  'what actually works',
  'trade-offs that matter',
  'a field guide',
  'from prototype to production',
  'beyond the basics',
  'a reference architecture',
  'common mistakes and how to avoid them',
  'a year in production',
  'what we learned the hard way',
  'the decisions that matter',
  "a builder's checklist",
] as const;

const GAMES = ['Escape room', 'Capture the flag', 'Build-off', 'Puzzle hunt', 'Team tournament', 'Scavenger hunt', 'Speed run'] as const;

/** "How {x} build ..." */
const INDUSTRY_ORGS: Readonly<Record<string, string>> = {
  'Financial Services': 'financial institutions',
  'Healthcare & Life Sciences': 'healthcare organizations',
  'Retail & Consumer Goods': 'retailers',
  'Manufacturing & Industrial': 'manufacturers',
  'Media & Entertainment': 'media companies',
  Automotive: 'automakers',
  Telecommunications: 'telecom operators',
  'Energy & Utilities': 'utilities',
  Games: 'game studios',
  Government: 'government agencies',
  'Travel & Hospitality': 'travel companies',
  'Transportation & Logistics': 'logistics companies',
  Education: 'universities',
};

/** "The running example is a fictional {x}" */
const INDUSTRY_ORG: Readonly<Record<string, string>> = {
  'Financial Services': 'bank',
  'Healthcare & Life Sciences': 'health system',
  'Retail & Consumer Goods': 'retailer',
  'Manufacturing & Industrial': 'manufacturer',
  'Media & Entertainment': 'streaming company',
  Automotive: 'automaker',
  Telecommunications: 'telecom operator',
  'Energy & Utilities': 'utility',
  Games: 'game studio',
  Government: 'government agency',
  'Travel & Hospitality': 'hotel chain',
  'Transportation & Logistics': 'logistics company',
  Education: 'university',
};

const DELIVERABLES = [
  'a reference architecture you can adapt',
  'a checklist for your next design review',
  'sample code you can reuse',
  'a plan for your first production rollout',
  'patterns you can apply the week you get back',
  'a short list of metrics worth tracking',
] as const;

type Template = readonly [() => string | null, number];

function pickTemplate(rng: Rng, templates: readonly Template[]): string {
  const usable = templates.filter(([, w]) => w > 0);
  for (let i = 0; i < 10; i++) {
    const out = rng.weighted(usable as Weighted<() => string | null>)();
    if (out) return out;
  }
  // Fall back to the first template that produces something.
  for (const [fn] of usable) {
    const out = fn();
    if (out) return out;
  }
  return '';
}

export function makeTitle(rng: Rng, c: Composed): string {
  const O = c.object;
  const [G, B] = c.verb;
  const [s1, s2] = c.services;
  const qualifiers = c.level <= 200 ? QUALIFIERS.filter((q) => q !== 'beyond the basics') : QUALIFIERS;
  const Q = () => rng.pick(qualifiers);
  const handsOn = ['Workshop', "Builders' session", 'Gamified learning'].includes(c.type);
  const g = handsOn || c.type === 'Code talk' || c.type === 'Lightning talk' || c.type === 'Innovation talk' ? 0.5 : 1;
  const ind = c.industry ? INDUSTRY_ORGS[c.industry] : undefined;

  const templates: Template[] = [
    [() => (s1 ? `${G} ${O} with ${s1}` : null), 4 * g],
    [() => (s1 && s2 ? `${G} ${O} with ${s1} and ${s2}` : null), 2.5 * g],
    [() => `${cap(O)}: ${Q()}`, 2 * g],
    [() => `${G} ${O}: ${Q()}`, 2 * g],
    [() => `${G} ${O} on AWS`, 0.8 * g],
    [() => (s1 ? `${cap(O)} with ${s1}: ${Q()}` : null), 1.2 * g],
    [() => (ind ? `${G} ${O} for ${ind}` : null), ind ? 3 : 0],
    [() => (ind ? `How ${ind} ${B} ${O}` : null), ind ? 1.5 : 0],
  ];
  if (c.level === 100) {
    templates.push(
      [() => `Getting started with ${O}`, 3 * g],
      [() => (s1 ? `An introduction to ${O} with ${s1}` : null), 2 * g],
      [() => `${cap(O)} fundamentals`, 1.5 * g],
    );
  } else if (c.level === 400) {
    templates.push(
      [() => (s1 ? `Deep dive: ${O} with ${s1}` : null), 2.5 * g],
      [() => (s1 ? `Under the hood: ${O} on ${s1}` : null), 1.5 * g],
      [() => `Advanced patterns for ${O}`, 2 * g],
    );
  } else if (c.level === 300 && !/scale/.test(O) && G !== 'Scaling') {
    templates.push([() => `${G} ${O} at scale`, 1 * g]);
  }
  switch (c.type) {
    case 'Workshop':
    case "Builders' session":
      templates.push([() => (s1 ? `${cap(B)} ${O} with ${s1}` : `${cap(B)} ${O} on AWS`), 4], [() => (s1 ? `Hands-on: ${B} ${O} with ${s1}` : null), 2]);
      break;
    case 'Code talk':
      templates.push([() => (s1 ? `Live coding: ${B} ${O} with ${s1}` : null), 2.5], [() => (s1 ? `Code walkthrough: ${O} with ${s1}` : null), 2]);
      break;
    case 'Lightning talk':
      templates.push([() => `${cap(O)} in 20 minutes`, 2], [() => (s1 ? `Quick take: ${O} with ${s1}` : null), 2], [() => `One pattern for ${O}`, 1.5]);
      break;
    case 'Innovation talk':
      templates.push([() => `The road ahead for ${O}`, 3], [() => `Reimagining ${O}`, 2], [() => `What's next for ${O}`, 1.5]);
      break;
    case 'Gamified learning':
      templates.push([() => `${rng.pick(GAMES)}: ${O}`, 6]);
      break;
    case 'Chalk talk':
      templates.push([() => `Whiteboarding ${O}`, 1.2]);
      break;
  }
  return pickTemplate(rng, templates);
}

function examTitle(rng: Rng, cert: string): string {
  return rng.pick([`Exam readiness: ${cert}`, `${cert}: domain review`, `${cert}: practice questions and study plan`, `Final review: ${cert}`]);
}

function examAbstract(rng: Rng, cert: string): string {
  const s1 = rng.pick([
    `Prepare for the ${cert} exam with a structured review of each exam domain.`,
    `Get ready for the ${cert} exam by working through sample questions with an instructor.`,
  ]);
  const s2 = rng.pick([
    'Learn how questions are framed and where candidates commonly lose points.',
    'Leave with a study plan and a list of resources for the weeks before your exam.',
  ]);
  return rng.chance(0.3) ? s1 : `${s1} ${s2}`;
}

export function makeAbstract(rng: Rng, c: Composed): string {
  const O = c.object;
  const [, B] = c.verb;
  const mentioned = c.services.slice(0, rng.chance(0.5) ? 2 : 1);
  const using = mentioned.length ? ` using ${joinAnd(mentioned)}` : '';
  const withS = mentioned.length ? ` with ${joinAnd(mentioned)}` : '';
  const s1Name = c.services[0];

  let intro: readonly string[];
  switch (c.type) {
    case 'Chalk talk':
      intro = [`In this chalk talk, work through how to ${B} ${O}${using}.`, `Join this chalk talk to whiteboard how to ${B} ${O}${using}.`];
      break;
    case 'Workshop':
      intro = [`In this workshop, you ${B} ${O}${using}.`, `Get hands-on as you ${B} ${O}${using}.`];
      break;
    case "Builders' session":
      intro = [`In this builders' session, you ${B} ${O}${using} with guidance from an expert.`, `Work in a small group to ${B} ${O}${using}.`];
      break;
    case 'Code talk':
      intro = [`In this code talk, watch the speakers ${B} ${O} live${using}.`, `Follow along as the speakers write the code to ${B} ${O}${using}.`];
      break;
    case 'Lightning talk':
      intro = [`In this lightning talk, get a fast, focused look at how to ${B} ${O}${using}.`, `In 20 minutes, see one proven way to ${B} ${O}${using}.`];
      break;
    case 'Innovation talk':
      intro = [
        `In this innovation talk, explore the road ahead for ${O}, with demos${mentioned.length ? ` built on ${joinAnd(mentioned)}` : ''}.`,
        `Hear how builders are rethinking ${O}${withS} and what it means for your roadmap.`,
      ];
      break;
    case 'Gamified learning':
      intro = [`Team up and race the clock to ${B} ${O}${using}.`, `Compete with other teams to ${B} ${O}${using}.`];
      break;
    default:
      intro =
        c.level === 100
          ? [`Get a practical introduction to ${O}${withS}.`, `Learn the essentials of how to ${B} ${O}${using}.`]
          : c.level === 400
            ? [`Dive deep into how to ${B} ${O}${using}.`, `Go beyond the basics and ${B} ${O}${using}.`]
            : [
                `Learn how to ${B} ${O}${using}.`,
                `This session shows how to ${B} ${O}${using}.`,
                `Discover practical ways to ${B} ${O}${using}.`,
                `Join this session to see how teams ${B} ${O}${using}.`,
              ];
  }
  const sentences = [rng.pick(intro)];
  const count = rng.weighted([
    [1, 0.15],
    [2, 0.45],
    [3, 0.4],
  ] as const);

  if (count >= 2) {
    const [a1, a2, a3] = rng.sample(c.track.aspects, 3);
    const org = c.industry ? INDUSTRY_ORG[c.industry] : undefined;
    const handsOn = ['Workshop', "Builders' session"].includes(c.type);
    const options: Array<[string, number]> = [];
    if (a1 && a2 && a3) {
      options.push([`Topics include ${a1}, ${a2}, and ${a3}.`, 1], [`Along the way, explore ${a1}, ${a2}, and ${a3}.`, 1]);
    }
    if (a1 && a2) {
      options.push(
        [`The discussion covers ${a1} and ${a2}.`, 1],
        [`Expect practical guidance on ${a1} and ${a2}.`, 1],
        [`You work through ${a1} and ${a2} step by step.`, handsOn ? 3 : 0],
        [`Bring your questions about ${a1} and ${a2}.`, c.type === 'Chalk talk' ? 2.5 : 0],
        [`Solve escalating challenges on ${a1} and ${a2}, and earn points as you go.`, c.type === 'Gamified learning' ? 6 : 0],
        [`The running example is a fictional ${org}, with a focus on ${a1} and ${a2}.`, org ? 3 : 0],
      );
    }
    if (options.length) sentences.push(rng.weighted(options));
  }

  if (count >= 3) {
    const plural = c.roles.map((r) => ROLE_PLURAL[r]).filter((r): r is string => Boolean(r));
    const options: Array<[string, number]> = [[`Leave with ${rng.pick(DELIVERABLES)}.`, 2]];
    if (plural.length >= 2) options.push([`Ideal for ${plural[0]} and ${plural[1]}.`, 1]);
    else if (plural.length === 1) options.push([`Ideal for ${plural[0]}.`, 1]);
    if (c.level === 100) {
      if (s1Name) options.push([`No prior experience with ${s1Name} is required.`, 2]);
      options.push([`This is a good starting point if you are new to ${O}.`, 1.5]);
    }
    if (c.level === 400) {
      if (s1Name) options.push([`This session assumes hands-on experience with ${s1Name}.`, 2]);
      options.push(['Expect code, architecture diagrams, and few slides.', 1]);
    }
    if (['Workshop', "Builders' session", 'Gamified learning'].includes(c.type)) {
      options.push(['A laptop is required to participate.', 2], ['Bring a laptop; a temporary sandbox account is provided.', 2]);
    }
    sentences.push(rng.weighted(options));
  }
  return sentences.join(' ');
}

/** Put the services a subject pairs with first; optionally swap one in (keeping the count) when none is present. */
function orderServices(rng: Rng, services: readonly string[], obj: ObjectDef, adjust: boolean): string[] {
  const paired = obj.services ?? [];
  if (paired.length === 0) return [...services];
  const matches = services.filter((s) => paired.includes(s));
  if (matches.length) return [...matches, ...services.filter((s) => !matches.includes(s))];
  if (!adjust) return [...services];
  const add = rng.pick(paired);
  return [add, ...services.filter((s) => s !== add)].slice(0, Math.max(1, services.length));
}

/**
 * Produces unique, leak-free titles and abstracts. When a LeakIndex is given (anonymize mode, or a
 * bootstrap run checked against a snapshot), candidates that match real content are regenerated.
 */
export class ContentFactory {
  private readonly usedTitles = new Set<string>();

  constructor(private readonly leaks?: LeakIndex) {}

  titleTaken(title: string): boolean {
    return this.usedTitles.has(normalizeText(title));
  }

  /**
   * A unique, leak-free title and abstract. The returned `services` are the context's services
   * reordered so the ones the chosen subject pairs with come first (titles mention the first).
   * With `adjustServices` (bootstrap), a paired service is swapped in when none is present;
   * without it (anonymize, where tags come from the snapshot), only compatible subjects are used.
   */
  make(rng: Rng, ctx: ContentContext, opts: { adjustServices?: boolean } = {}): { title: string; abstract: string; services: string[] } {
    const all = ctx.track.objects;
    const compatible = all.filter((obj) => !obj.services?.length || obj.services.some((s) => ctx.services.includes(s)));
    const pool = opts.adjustServices || ctx.services.length === 0 || compatible.length === 0 ? all : compatible;
    let fallback: { composed: Composed; services: string[] } | undefined;
    for (let attempt = 0; attempt < 120; attempt++) {
      const obj = rng.pick(pool);
      const services = orderServices(rng, ctx.services, obj, Boolean(opts.adjustServices));
      // Only name services in the text when the subject naturally pairs with them.
      const mentioned = obj.services?.length || ctx.track.objects.every((x) => !x.services?.length) ? services : [];
      const composed: Composed = { ...ctx, services: mentioned, object: obj.text, verb: rng.pick(obj.verbs ?? ctx.track.verbs) };
      fallback ??= { composed, services };
      const title = ctx.cert ? examTitle(rng, ctx.cert) : makeTitle(rng, composed);
      if (!title || title.length > 100 || this.titleTaken(title)) continue;
      if (this.leaks && !this.leaks.titleIsClean(title)) continue;
      const abstract = this.abstractFor(rng, composed);
      if (abstract === undefined) continue;
      this.usedTitles.add(normalizeText(title));
      return { title, abstract, services };
    }
    // Template space exhausted for this context: disambiguate with a part number.
    const { composed, services } = fallback as { composed: Composed; services: string[] };
    const base = ctx.cert ? examTitle(rng, ctx.cert) : makeTitle(rng, composed);
    for (let n = 2; n < 1000; n++) {
      const title = `${base}, part ${n}`;
      if (this.titleTaken(title) || (this.leaks && !this.leaks.titleIsClean(title))) continue;
      const abstract = this.abstractFor(rng, composed) ?? '';
      this.usedTitles.add(normalizeText(title));
      return { title, abstract, services };
    }
    throw new Error('Could not generate a unique title');
  }

  private abstractFor(rng: Rng, c: Composed): string | undefined {
    for (let i = 0; i < 12; i++) {
      const abstract = c.cert ? examAbstract(rng, c.cert) : makeAbstract(rng, c);
      if (!this.leaks || this.leaks.abstractIsClean(abstract)) return abstract;
    }
    return undefined;
  }

  /** Fictional "Name, Role, Company" speakers, none matching a real speaker. */
  speakers(rng: Rng, count: number): Speaker[] {
    const out: Speaker[] = [];
    const firsts = new Set<string>();
    const lasts = new Set<string>();
    for (let i = 0; i < count; i++) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const first = rng.pick(FIRST_NAMES);
        const last = rng.pick(LAST_NAMES);
        if (firsts.has(first) || lasts.has(last)) continue;
        const full = `${first} ${last}, ${rng.pick(SPEAKER_ROLES)}, ${rng.pick(COMPANIES)}`;
        if (this.leaks && (this.leaks.checkSpeaker(full).length > 0 || this.leaks.checkText(full).length > 0)) continue;
        firsts.add(first);
        lasts.add(last);
        out.push({ name: full });
        break;
      }
    }
    return out;
  }

  /** A title for a fixed, non-topical item (expo, labs), falling back through candidates if one is taken or leaks. */
  fixedTitle(candidates: readonly string[]): string {
    for (const t of candidates) {
      if (!this.leaks || this.leaks.titleIsClean(t)) return t;
    }
    for (let n = 1; ; n++) {
      const t = `${candidates[candidates.length - 1] ?? 'Demo item'} ${n}`;
      if (!this.leaks || this.leaks.titleIsClean(t)) return t;
    }
  }

  fixedAbstract(candidates: readonly string[]): string | undefined {
    return candidates.find((a) => !this.leaks || this.leaks.abstractIsClean(a));
  }
}
