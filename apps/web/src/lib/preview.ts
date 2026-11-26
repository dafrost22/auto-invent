import { localDate } from '@auto-invent/core';

/**
 * A preview chosen before the event ends when the event starts, so a tab left open over the
 * weekend shows the real time. A preview picked during the event stays until it's cleared.
 */
export function previewExpired(previewSetAt: number | null, now: number, firstDay: string, tz: string): boolean {
  return previewSetAt !== null && localDate(previewSetAt, tz) < firstDay && localDate(now, tz) >= firstDay;
}
