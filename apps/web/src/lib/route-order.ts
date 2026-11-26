import type { PlanItem } from '@auto-invent/core';

/**
 * Items in the order you live them. A party's trip there can leave after the party starts
 * (arriving a little late is fine), so sorted by time it would come after the party; this moves
 * such a trip back in front of the event it leads to.
 */
export function routeOrder(items: PlanItem[]): PlanItem[] {
  const out = [...items];
  for (let k = 1; k < out.length; k++) {
    const leg = out[k]!;
    const prev = out[k - 1]!;
    if (leg.kind === 'travel' && prev.kind === 'commitment' && leg.leg.to === prev.placeId && leg.start >= prev.start && leg.start < prev.end) {
      out[k - 1] = leg;
      out[k] = prev;
    }
  }
  return out;
}
