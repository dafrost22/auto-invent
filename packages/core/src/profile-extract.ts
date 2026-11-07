import type { Catalog } from './catalog';
import { vocabulary } from './catalog';
import { emptyProfile, type Profile, type Seniority } from './profile';

/**
 * No-LLM fallback: build a profile from a resume or description by matching the catalog's
 * own vocabulary (services, topics, areas, roles, industries). The attendee then adjusts tags.
 */
export function extractProfileKeywords(text: string, catalog: Catalog): Profile {
  const p = emptyProfile();
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  const vocab = vocabulary(catalog);

  const find = (terms: string[]) =>
    terms.filter((term) => {
      const variants = variantsOf(term);
      return variants.some((v) => v.length >= 3 && new RegExp(`[^a-z0-9]${escapeRe(v)}[^a-z0-9]`).test(t));
    });

  p.services = find(vocab.services);
  p.topics = find(vocab.topics);
  p.areasOfInterest = find(vocab.areasOfInterest);
  p.industries = find(vocab.industries);
  p.roles = find(vocab.roles);

  // Topic hints from services: if you use Lambda you probably care about serverless.
  const topicsFromServices = new Map<string, number>();
  for (const s of catalog.sessions) {
    if (s.tags.services.some((x) => p.services.includes(x))) for (const tp of s.tags.topics) topicsFromServices.set(tp, (topicsFromServices.get(tp) ?? 0) + 1);
  }
  for (const [tp] of [...topicsFromServices.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)) if (!p.topics.includes(tp)) p.topics.push(tp);

  p.seniority = seniorityOf(t);
  p.levels = { junior: [100, 200], mid: [200, 300], senior: [300, 400], principal: [300, 400, 500], executive: [100, 200] }[p.seniority];
  if (/\b(hands[- ]on|workshop|build(er|ing)|code|coding)\b/.test(t)) p.handsOn = 0.7;
  if (/\b(new to|learn(ing)?|explor(e|ing)|moving to|transition(ing)?|curious)\b/.test(t)) p.explore = 0.6;
  p.goals = goalsOf(text);
  p.summary = summaryOf(p);
  return p;
}

function seniorityOf(t: string): Seniority {
  if (/\b(vp|vice president|cto|cio|ciso|chief|head of|director)\b/.test(t)) return 'executive';
  if (/\b(principal|distinguished|staff|architect)\b/.test(t)) return 'principal';
  if (/\b(senior|sr\.?|lead|manager)\b/.test(t)) return 'senior';
  if (/\b(junior|jr\.?|intern|graduate|entry[- ]level|student)\b/.test(t)) return 'junior';
  return 'mid';
}

function goalsOf(text: string): string[] {
  const m = text.match(/(?:want to|looking to|goal is to|hoping to|interested in|focus(?:ing)? on)\s+([^.\n]{8,120})/gi) ?? [];
  return m.slice(0, 4).map((g) => g.trim());
}

function summaryOf(p: Profile): string {
  const role = p.roles[0] ?? 'Builder';
  const focus = [...p.services.slice(0, 3), ...p.areasOfInterest.slice(0, 2)].join(', ');
  return `${cap(p.seniority)} ${role.toLowerCase()}${focus ? ` focused on ${focus}` : ''}.`;
}

/** "Amazon EventBridge" also matches "EventBridge"; "AWS Lambda" also matches "Lambda". */
function variantsOf(term: string): string[] {
  const lower = term.toLowerCase();
  const out = [lower, lower.replace(/^(amazon|aws)\s+/, '')];
  // "Amazon Elastic Compute Cloud (Amazon EC2)" also matches "Amazon EC2" and "EC2".
  const paren = lower.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (paren) {
    const [, long, short] = paren as unknown as [string, string, string];
    out.push(long, long.replace(/^(amazon|aws)\s+/, ''), short, short.replace(/^(amazon|aws)\s+/, ''));
  }
  return [...new Set(out.map((v) => v.trim()).filter(Boolean))];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
