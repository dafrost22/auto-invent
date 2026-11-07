/**
 * Fictional demo personas. People and companies are invented (AWS's own placeholder names:
 * AnyCompany, Octank, Example Corp). Anchors are picked from the generated catalog by tag fit.
 */
import { baseCode } from './guardrail';
import { levelNumber } from './bootstrap';
import { overlaps, toMinutes } from './schedule';
import type { Persona, Profile, Session } from './types';

type PersonaDef = Omit<Persona, 'anchors'> & { anchorCount: 2 | 3 };

export const PERSONA_DEFS: readonly PersonaDef[] = [
  {
    id: 'platform-engineer',
    name: 'Saanvi Sarkar',
    headline: 'Staff Platform Engineer, Octank Logistics',
    hotelId: 'flamingo',
    days: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'],
    anchorCount: 3,
    resumeText: [
      'Saanvi Sarkar (fictional demo persona). Staff Platform Engineer, Octank Logistics, 2021 to present.',
      'Leads a six-person platform team that runs more than 400 AWS Lambda functions and an Amazon EventBridge bus carrying about 30 million shipment events a day.',
      'Introduced AWS CDK golden-path templates that cut new-service setup from two weeks to one day, and owns the SLOs and on-call runbooks for the order pipeline.',
      'Previously Senior Software Engineer at AnyCompany Retail (2017 to 2021), where she moved a monolithic checkout service to Amazon ECS on AWS Fargate and built the first tracing dashboards in Amazon CloudWatch.',
      'Skills: TypeScript, Go, AWS Step Functions, Amazon DynamoDB, Amazon SQS, OpenTelemetry, infrastructure as code, incident review.',
      'Education: B.S. in Computer Science, Example State University.',
      'At re:Invent she wants deep, hands-on sessions on event-driven design, orchestration and platform engineering.',
    ].join(' '),
    profile: {
      summary:
        'Senior platform engineer running a large serverless, event-driven estate who wants advanced, hands-on sessions on orchestration, observability and internal platforms.',
      roles: ['Developer / Engineer', 'DevOps Engineer'],
      seniority: 'senior',
      levels: [300, 400],
      services: [
        'AWS Lambda',
        'Amazon EventBridge',
        'AWS Step Functions',
        'Amazon API Gateway',
        'Amazon SQS',
        'Amazon DynamoDB',
        'AWS CDK',
        'Amazon ECS',
        'AWS Fargate',
        'Amazon CloudWatch',
      ],
      topics: ['Serverless Compute', 'Containers', 'DevOps', 'Architecture'],
      areasOfInterest: ['Event-Driven Architecture', 'Platform Engineering', 'Observability', 'Resilience', 'Cost Optimization'],
      industries: ['Transportation & Logistics'],
      goals: [
        'Harden the event-driven order pipeline before peak season',
        'Decide between Step Functions and a homegrown orchestrator for long-running workflows',
        'Bring back golden-path patterns for the internal developer platform',
      ],
      excludes: ['Business Applications', 'Internet of Things'],
      explore: 0.3,
      handsOn: 0.75,
    },
  },
  {
    id: 'data-scientist',
    name: 'Mateo Jackson',
    headline: 'Senior Data Scientist, AnyCompany Health',
    hotelId: 'park-mgm',
    days: ['2026-11-30', '2026-12-01', '2026-12-02'],
    anchorCount: 3,
    resumeText: [
      'Mateo Jackson (fictional demo persona). Senior Data Scientist, AnyCompany Health, 2020 to present.',
      'Builds forecasting and risk models for a fictional regional hospital network using Amazon SageMaker AI, with feature pipelines in AWS Glue and Amazon Athena.',
      'Recently asked to lead the team’s first generative AI project: a retrieval-augmented assistant that answers clinicians’ questions about internal care guidelines.',
      'Previously a data analyst at Example Corp (2016 to 2020), where he automated weekly reporting and moved it from spreadsheets to Amazon Redshift.',
      'Skills: Python, SQL, pandas, PyTorch, experiment design, model monitoring, stakeholder communication.',
      'Education: M.S. in Statistics, Example State University.',
      'He is comfortable with classic machine learning but new to foundation models, agents and evaluation of LLM output, and he needs to understand guardrails for regulated data before anything reaches production.',
    ].join(' '),
    profile: {
      summary:
        'Data scientist with a classic ML background moving into generative AI, looking for intermediate sessions on RAG, evaluation, guardrails and agents in a regulated setting.',
      roles: ['Data Scientist', 'Data Engineer'],
      seniority: 'mid',
      levels: [200, 300],
      services: [
        'Amazon SageMaker AI',
        'Amazon Bedrock',
        'Amazon Bedrock AgentCore',
        'Amazon OpenSearch Service',
        'Amazon S3 Vectors',
        'AWS Glue',
        'Amazon Athena',
        'Amazon Redshift',
      ],
      topics: ['Artificial Intelligence', 'Analytics'],
      areasOfInterest: ['Generative AI', 'Agentic AI', 'Machine Learning', 'Responsible AI', 'Data Governance'],
      industries: ['Healthcare & Life Sciences'],
      goals: [
        'Ship a first retrieval-augmented generation prototype over internal care guidelines',
        'Learn how to evaluate LLM output rigorously',
        'Understand guardrails and responsible AI practices for regulated data',
      ],
      excludes: ['Networking & Content Delivery', 'Internet of Things'],
      explore: 0.7,
      handsOn: 0.6,
    },
  },
  {
    id: 'security-architect',
    name: 'Nikki Wolf',
    headline: 'Principal Security Architect, Example Bank',
    hotelId: 'wynn',
    days: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'],
    anchorCount: 3,
    resumeText: [
      'Nikki Wolf (fictional demo persona). Principal Security Architect, Example Bank, 2019 to present.',
      'Owns the cloud security reference architecture for a fictional bank with more than 300 AWS accounts in AWS Organizations.',
      'Designed the bank’s data perimeter with service control policies and VPC endpoint policies, rolled out AWS IAM Identity Center to 9,000 employees, and centralized findings from Amazon GuardDuty and AWS Security Hub into Amazon Security Lake.',
      'Previously a security engineer at Octank (2014 to 2019), running incident response and key management with AWS KMS.',
      'Skills: IAM policy design, threat modeling, detection engineering, audit readiness, zero trust networking.',
      'Certifications: a fictional collection of security credentials.',
      'This year she is evaluating how to secure AI agents that call internal tools, and how to automate evidence collection for regulators.',
    ].join(' '),
    profile: {
      summary:
        'Principal security architect at a heavily regulated, multi-account organization, looking for advanced sessions on data perimeters, zero trust, detection and securing AI agents.',
      roles: ['Security Professional', 'Solutions Architect'],
      seniority: 'principal',
      levels: [300, 400],
      services: [
        'AWS IAM',
        'AWS IAM Identity Center',
        'Amazon GuardDuty',
        'AWS Security Hub',
        'AWS KMS',
        'Amazon Verified Permissions',
        'AWS Verified Access',
        'Amazon Security Lake',
        'AWS Organizations',
        'AWS Network Firewall',
      ],
      topics: ['Security', 'Networking & Content Delivery', 'Architecture'],
      areasOfInterest: ['Zero Trust', 'Compliance', 'Data Governance', 'Multi-Account Management', 'Resilience'],
      industries: ['Financial Services'],
      goals: [
        'Design data perimeters that scale across hundreds of accounts',
        'Evaluate security controls for AI agents that call internal tools',
        'Automate evidence collection for audits',
      ],
      excludes: ['Business Applications'],
      explore: 0.35,
      handsOn: 0.45,
    },
  },
  {
    id: 'engineering-leader',
    name: 'Alejandro Rosalez',
    headline: 'VP of Engineering, AnyCompany Retail',
    hotelId: 'venetian',
    days: ['2026-12-01', '2026-12-02', '2026-12-03'],
    anchorCount: 2,
    resumeText: [
      'Alejandro Rosalez (fictional demo persona). VP of Engineering, AnyCompany Retail, 2022 to present.',
      'Leads 14 engineering teams, about 120 people, across e-commerce, stores and supply chain for a fictional retailer.',
      'Sponsored the company’s move out of two data centers and is now accountable for its AI strategy, including a customer service assistant built on Amazon Connect and an internal knowledge assistant.',
      'Previously Director of Engineering at Unicorn Rentals (2016 to 2022), where he grew the platform group from 8 to 40 engineers and cut infrastructure spend by a quarter.',
      'Strengths: org design, portfolio planning, vendor strategy, board-level communication.',
      'Education: MBA, Example Business School.',
      'At re:Invent he wants business-focused, foundational sessions that help him build a credible AI roadmap, understand what agentic AI means for developer productivity, and benchmark modernization business cases.',
    ].join(' '),
    profile: {
      summary:
        'Engineering executive setting AI and modernization strategy for a retailer, looking for foundational, business-focused sessions and executive perspectives rather than deep technical content.',
      roles: ['IT Executive', 'Business Executive'],
      seniority: 'executive',
      levels: [100, 200],
      services: ['Amazon Bedrock', 'Amazon Q Business', 'Amazon Connect', 'Amazon Q Developer', 'AWS Transform'],
      topics: ['Business Applications', 'Migration & Modernization', 'Artificial Intelligence'],
      areasOfInterest: ['Generative AI', 'Innovation & Transformation', 'Customer Experience', 'Modernization', 'Cost Optimization'],
      industries: ['Retail & Consumer Goods'],
      goals: [
        'Build a credible 2027 AI roadmap with measurable outcomes',
        'Understand what agentic AI means for developer productivity and team planning',
        'Benchmark modernization programs and their business cases',
      ],
      excludes: ['Internet of Things'],
      explore: 0.6,
      handsOn: 0.15,
    },
  },
];

const HANDS_ON_TYPES = new Set(['Workshop', "Builders' session", 'Gamified learning', 'Code talk']);

const overlapCount = (a: readonly string[] | undefined, b: readonly string[]) => (a ?? []).filter((x) => b.includes(x)).length;

/** Simple tag-fit score, only used to choose plausible anchors for the fixture. */
export function scoreSession(s: Session, p: Profile): number {
  let score =
    3 * overlapCount(s.services, p.services) +
    2 * overlapCount(s.topics, p.topics) +
    1.5 * overlapCount(s.areasOfInterest, p.areasOfInterest) +
    1 * overlapCount(s.roles, p.roles) +
    0.5 * overlapCount(s.industries, p.industries);
  const lvl = levelNumber(s.level);
  if (lvl !== undefined) score += p.levels.includes(lvl) ? 2 : -3;
  if (overlapCount(s.topics, p.excludes) > 0 || overlapCount(s.services, p.excludes) > 0) score -= 5;
  if (s.type && HANDS_ON_TYPES.has(s.type)) score += (p.handsOn - 0.5) * 3;
  return score;
}

export function pickAnchors(sessions: readonly Session[], def: Pick<PersonaDef, 'days' | 'profile' | 'anchorCount'>): string[] {
  const candidates = sessions
    .filter(
      (s) =>
        !s.isAllDaySession &&
        s.sessionTime?.date &&
        s.sessionTime.time &&
        def.days.includes(s.sessionTime.date) &&
        (s.experiences?.length ?? 0) === 0 &&
        s.seatAvailability !== 'unavailable' &&
        (levelNumber(s.level) === undefined || def.profile.levels.includes(levelNumber(s.level) as number)),
    )
    .map((s) => ({ s, score: scoreSession(s, def.profile) }))
    .sort((a, b) => b.score - a.score || a.s.sessionId.localeCompare(b.s.sessionId));

  const chosen: Session[] = [];
  const interval = (s: Session): [number, number] => {
    const start = toMinutes(s.sessionTime?.time ?? '00:00');
    return [start, start + (Number(s.sessionTime?.length) || 60)];
  };
  // First pass spreads anchors across days; the second allows a shared day without double-booking
  // (30-minute travel buffer). The second pass only matters for small catalogs.
  for (const spreadDays of [true, false]) {
    for (const { s } of candidates) {
      if (chosen.length >= def.anchorCount) break;
      if (chosen.includes(s)) continue;
      const group = baseCode(s.abbreviation ?? s.sessionId);
      if (chosen.some((c) => baseCode(c.abbreviation ?? c.sessionId) === group)) continue;
      const sameDay = chosen.filter((c) => c.sessionTime?.date === s.sessionTime?.date);
      if (spreadDays && sameDay.length > 0) continue;
      if (sameDay.some((c) => overlaps(interval(c), interval(s), 30))) continue;
      chosen.push(s);
    }
  }
  return chosen.map((s) => s.sessionId);
}

export function buildPersonas(sessions: readonly Session[]): Persona[] {
  return PERSONA_DEFS.map(({ anchorCount, ...def }) => ({
    id: def.id,
    name: def.name,
    headline: def.headline,
    resumeText: def.resumeText,
    hotelId: def.hotelId,
    days: [...def.days],
    anchors: pickAnchors(sessions, { days: def.days, profile: def.profile, anchorCount }),
    profile: {
      summary: def.profile.summary,
      roles: [...def.profile.roles],
      seniority: def.profile.seniority,
      levels: [...def.profile.levels],
      services: [...def.profile.services],
      topics: [...def.profile.topics],
      areasOfInterest: [...def.profile.areasOfInterest],
      industries: [...def.profile.industries],
      goals: [...def.profile.goals],
      excludes: [...def.profile.excludes],
      explore: def.profile.explore,
      handsOn: def.profile.handsOn,
    },
  }));
}
