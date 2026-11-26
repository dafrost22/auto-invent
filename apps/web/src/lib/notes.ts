import { conflictDay, type Catalog, type Conflict, type DayPlan, type PlanRequest, type WeekPlan } from '@auto-invent/core';
import { dayShort } from './format';

/**
 * A clash between two fixed items isn't a warning: both stay on the list and the Day view
 * offers the switch right on the card of the one the plan goes to.
 */
export const isChoice = (c: Conflict) => c.ids.length === 2;

/** The notes for one day: its own warnings, and conflicts that are on it and still need attention. */
export function dayNotes(week: WeekPlan, day: DayPlan, request: PlanRequest | null, catalog: Catalog | null, tz: string): string[] {
  const conflicts = week.conflicts.filter((c) => {
    if (isChoice(c)) return false;
    const d = catalog ? conflictDay(c, request ?? week.request, catalog, tz) : c.date;
    return !d || d === day.date;
  });
  return [...new Set([...conflicts.map((c) => c.message), ...day.warnings])];
}

/**
 * What a proposed change newly causes, compared with the plan as it is: notes the attendee has
 * already seen aren't repeated, and each says which day it's about.
 */
export function newNotes(current: WeekPlan | null, proposed: WeekPlan): string[] {
  const had = new Set([...(current?.conflicts ?? []).map((c) => c.message), ...(current?.days ?? []).flatMap((d) => d.warnings.map((w) => `${d.date}|${w}`))]);
  return [
    ...proposed.conflicts
      .filter((c) => !had.has(c.message))
      .map((c) => (isChoice(c) ? `${c.message} Both stay on your list: switch between them from the Day view.` : c.message)),
    ...proposed.days.flatMap((d) => d.warnings.filter((w) => !had.has(`${d.date}|${w}`)).map((w) => `${dayShort(d.date)}: ${w}`)),
  ];
}
