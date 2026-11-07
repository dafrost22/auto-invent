import { CostExplorerClient, GetCostAndUsageCommand } from '@aws-sdk/client-cost-explorer';

/**
 * Opt-in, local only: which AWS services the attendee's own account actually uses (by cost,
 * last 90 days). One Cost Explorer request, which AWS bills at a small per-request fee.
 * The result is only an input to the profile and never leaves this machine.
 */
export async function awsFootprint(): Promise<Array<{ service: string; usd: number }>> {
  const ce = new CostExplorerClient({ region: 'us-east-1' });
  const end = new Date();
  const start = new Date(end.getTime() - 90 * 86_400_000);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const r = await ce.send(
    new GetCostAndUsageCommand({
      TimePeriod: { Start: day(start), End: day(end) },
      Granularity: 'MONTHLY',
      Metrics: ['UnblendedCost'],
      GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
    }),
  );
  const totals = new Map<string, number>();
  for (const period of r.ResultsByTime ?? [])
    for (const g of period.Groups ?? []) {
      const name = g.Keys?.[0];
      const usd = Number(g.Metrics?.UnblendedCost?.Amount ?? 0);
      if (name) totals.set(name, (totals.get(name) ?? 0) + usd);
    }
  return [...totals.entries()]
    .filter(([name, usd]) => usd >= 0.5 && !/^Tax$|Support|Marketplace/i.test(name))
    .map(([service, usd]) => ({ service: normalizeService(service), usd: Math.round(usd * 100) / 100 }))
    .sort((a, b) => b.usd - a.usd);
}

/** Cost Explorer names → catalog-style names ("Amazon Elastic Compute Cloud - Compute" → "Amazon EC2"). */
function normalizeService(name: string): string {
  const map: Record<string, string> = {
    'Amazon Elastic Compute Cloud - Compute': 'Amazon EC2',
    'EC2 - Other': 'Amazon EC2',
    'Amazon Simple Storage Service': 'Amazon S3',
    'Amazon Relational Database Service': 'Amazon RDS',
    'Amazon Elastic Container Service': 'Amazon ECS',
    'Amazon Elastic Container Service for Kubernetes': 'Amazon EKS',
    'Amazon Elastic Kubernetes Service': 'Amazon EKS',
    'Amazon Simple Queue Service': 'Amazon SQS',
    'Amazon Simple Notification Service': 'Amazon SNS',
    'Amazon Virtual Private Cloud': 'Amazon VPC',
    'AmazonCloudWatch': 'Amazon CloudWatch',
    'Amazon Elastic Load Balancing': 'Elastic Load Balancing',
    'Amazon OpenSearch Service': 'Amazon OpenSearch Service',
  };
  return map[name] ?? name;
}
