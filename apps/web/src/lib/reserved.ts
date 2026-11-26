import type { PlanRequest } from '@auto-invent/core';

/**
 * The reservations on the attendee's official schedule, when they differ from the ones the plan
 * keeps locked; null when they match or there's nothing to compare. A seat released or taken in
 * the official app shows up here.
 */
export function liveReserved(request: PlanRequest | null | undefined, schedule: { reserved: string[] } | null | undefined): string[] | null {
  if (!request || !schedule) return null;
  const live = [...new Set(schedule.reserved)];
  const held = new Set(request.reserved);
  return live.length === held.size && live.every((id) => held.has(id)) ? null : live;
}
