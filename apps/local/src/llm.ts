import { BedrockClient, ListInferenceProfilesCommand } from '@aws-sdk/client-bedrock';
import { Agent, BedrockModel, type Model } from '@strands-agents/sdk';
import { z } from 'zod';
import type { LlmHints, Profile } from '@auto-invent/core';

/**
 * AI layer, built on the Strands Agents SDK with Claude on Amazon Bedrock, using the attendee's
 * own AWS credentials (default chain / AWS_PROFILE). Everything works without it; this only
 * improves profile understanding, reranking, invite parsing and the concierge agent.
 */
/**
 * Default models (Bedrock inference profile ids, confirmed with ListInferenceProfiles on
 * 2026-09-30): Claude Sonnet 5.5 for planning and the concierge, Claude Haiku 4.5 for bulk
 * reranking and memory extraction. Override with AUTO_INVENT_BEDROCK_MODEL / _FAST_MODEL.
 */
export const DEFAULT_MODEL = 'global.anthropic.claude-sonnet-5-5';
export const DEFAULT_FAST_MODEL = 'global.anthropic.claude-haiku-4-5-20251001-v1:0';

export class Llm {
  model: string | null = null;
  fastModel: string | null = null;
  region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
  reason = 'not initialised';
  private ready = false;
  /** Whether a Bedrock API key (AWS_BEARER_TOKEN_BEDROCK) is configured instead of AWS credentials. */
  private readonly apiKey = process.env.AWS_BEARER_TOKEN_BEDROCK || undefined;

  async init(): Promise<void> {
    if (process.env.AUTO_INVENT_NO_LLM) {
      this.reason = 'disabled by AUTO_INVENT_NO_LLM';
      return;
    }
    try {
      let smart = process.env.AUTO_INVENT_BEDROCK_MODEL || null;
      let fast = process.env.AUTO_INVENT_BEDROCK_FAST_MODEL || null;
      if (!smart || !fast) {
        // Prefer the defaults when this account has them; otherwise the newest Sonnet/Haiku it has.
        // If listing isn't permitted, go with the defaults and let the first call report problems.
        try {
          const available = await listInferenceProfiles(this.region);
          const found = pickModels(available);
          smart ??= available.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : found.smart;
          fast ??= available.includes(DEFAULT_FAST_MODEL) ? DEFAULT_FAST_MODEL : found.fast ?? smart;
        } catch (err) {
          if (!this.apiKey) throw err;
          smart ??= DEFAULT_MODEL;
          fast ??= DEFAULT_FAST_MODEL;
        }
      }
      if (!smart) {
        this.reason = 'no Claude models are enabled in Bedrock for this account and region';
        return;
      }
      this.model = smart;
      this.fastModel = fast ?? smart;
      this.ready = true;
      this.reason = 'ok';
    } catch (err) {
      this.reason = `Bedrock unavailable (${(err as Error).name}): check AWS credentials and model access`;
    }
  }

  get available(): boolean {
    return this.ready;
  }

  /** A Strands Bedrock model for the planning/chat model or the cheap bulk model. */
  bedrock(kind: 'smart' | 'fast', maxTokens = 2000): Model {
    if (!this.ready) throw new Error('LLM not available');
    return new BedrockModel({
      modelId: kind === 'fast' ? this.fastModel! : this.model!,
      region: this.region,
      maxTokens,
      // No temperature: newer Claude models on Bedrock reject it as deprecated.
      // A Bedrock API key in AWS_BEARER_TOKEN_BEDROCK is picked up by the AWS SDK itself;
      // passing it here as well would send two Authorization headers.
    });
  }

  /** One structured answer from a short-lived Strands agent (no tools, no memory). */
  private async structured<S extends z.ZodType>(schema: S, opts: { kind: 'smart' | 'fast'; system: string; prompt: string; maxTokens?: number }): Promise<z.infer<S>> {
    const agent = new Agent({ model: this.bedrock(opts.kind, opts.maxTokens), systemPrompt: opts.system, printer: false, name: 'auto-invent-structured' });
    const result = await agent.invoke(opts.prompt, { structuredOutputSchema: schema });
    if (result.structuredOutput === undefined) throw new Error('No structured answer from the model');
    return result.structuredOutput as z.infer<S>;
  }

  async extractProfile(text: string, vocab: Record<string, string[]>): Promise<Profile> {
    const pick = (k: string, n = 250) => (vocab[k] ?? []).slice(0, n).join(' | ');
    return this.structured(PROFILE_SCHEMA, {
      kind: 'smart',
      system:
        "You turn an AWS re:Invent attendee's resume or self-description into a planning profile. " +
        'Use ONLY values from the provided catalog vocabularies for roles, services, topics, areasOfInterest and industries. ' +
        'Never include personal details (names, employers, contact info) in any field. Keep the summary to one sentence, in second person.',
      prompt: `Catalog vocabularies:\nroles: ${pick('roles')}\nservices: ${pick('services', 400)}\ntopics: ${pick('topics')}\nareasOfInterest: ${pick('areasOfInterest')}\nindustries: ${pick('industries')}\n\nAttendee text:\n"""\n${text.slice(0, 8000)}\n"""`,
    });
  }

  async rerank(profile: Profile, candidates: Array<{ id: string; title: string; abstract: string; type: string; level: string }>): Promise<LlmHints> {
    const r = await this.structured(RERANK_SCHEMA, {
      kind: 'fast',
      maxTokens: 4000,
      system:
        'You rank re:Invent sessions for one attendee. Score each 0–1 for how much they should attend in person, and give a short "why" (max 12 words, second person, specific to the session). Return every id you were given.',
      prompt: `Attendee profile:\n${JSON.stringify(profile)}\n\nSessions:\n${candidates
        .map((c) => `- ${c.id} | ${c.type} | ${c.level} | ${c.title} :: ${c.abstract.slice(0, 280)}`)
        .join('\n')}`,
    });
    return Object.fromEntries(r.ranked.map((x) => [x.id, { score: Math.max(0, Math.min(1, x.score)), why: x.why }]));
  }

  async parseInvite(text: string, places: Array<{ id: string; name: string }>, today: string): Promise<InviteDraft> {
    return this.structured(INVITE_SCHEMA, {
      kind: 'fast',
      system:
        'Extract one event from an invitation for an attendee at AWS re:Invent in Las Vegas (Nov 30 – Dec 4, 2026, America/Los_Angeles). ' +
        'Match the location to one of the known place ids when possible; otherwise return placeId null and the location text.',
      prompt: `Known places: ${places.map((p) => `${p.id}=${p.name}`).join(', ')}\nToday is ${today}.\n\nInvitation:\n"""\n${text.slice(0, 6000)}\n"""`,
    });
  }
}

const PROFILE_SCHEMA = z.object({
  summary: z.string(),
  roles: z.array(z.string()),
  seniority: z.enum(['junior', 'mid', 'senior', 'principal', 'executive']),
  levels: z.array(z.number()).describe('Preferred levels among 100, 200, 300, 400, 500'),
  services: z.array(z.string()),
  topics: z.array(z.string()),
  areasOfInterest: z.array(z.string()),
  industries: z.array(z.string()),
  goals: z.array(z.string()),
  excludes: z.array(z.string()),
  explore: z.number().describe('0 = deepen current stack, 1 = explore new areas'),
  handsOn: z.number().describe('0 = lectures, 1 = hands-on'),
});

const RERANK_SCHEMA = z.object({ ranked: z.array(z.object({ id: z.string(), score: z.number(), why: z.string() })) });

const INVITE_SCHEMA = z.object({
  title: z.string(),
  date: z.string().describe('YYYY-MM-DD'),
  start: z.string().describe('HH:MM 24h local'),
  end: z.string().describe('HH:MM 24h local'),
  placeId: z.string().nullable(),
  locationText: z.string(),
  kind: z.enum(['meeting', 'event', 'party', 'other']),
});

export type InviteDraft = z.infer<typeof INVITE_SCHEMA>;

/** Active inference profile ids for this account and region. */
export async function listInferenceProfiles(region: string): Promise<string[]> {
  const client = new BedrockClient({ region });
  const ids: string[] = [];
  let nextToken: string | undefined;
  do {
    const r = await client.send(new ListInferenceProfilesCommand({ maxResults: 100, ...(nextToken ? { nextToken } : {}) }));
    for (const p of r.inferenceProfileSummaries ?? []) if (p.inferenceProfileId && p.status === 'ACTIVE') ids.push(p.inferenceProfileId);
    nextToken = r.nextToken;
  } while (nextToken);
  return ids;
}

/** The newest Claude Sonnet (planning, chat) and Haiku (bulk) among the given profile ids. */
export function pickModels(ids: string[]): { smart: string | null; fast: string | null } {
  const claude = ids.filter((id) => id.includes('anthropic.claude'));
  const version = (id: string) => {
    const m = id.match(/claude-(?:[a-z]+-)?(\d+)(?:-(\d{1,2}))?(?:-|$|:)/);
    return m ? Number(m[1]) + Number(m[2] ?? 0) / 10 : 0;
  };
  const prefer = (xs: string[]) =>
    xs.sort((a, b) => version(b) - version(a) || (a.startsWith('global.') ? -1 : 0) - (b.startsWith('global.') ? -1 : 0) || a.localeCompare(b))[0] ?? null;
  return { smart: prefer(claude.filter((id) => id.includes('sonnet'))), fast: prefer(claude.filter((id) => id.includes('haiku'))) };
}
