import type { Commitment } from '@auto-invent/core';

/**
 * What the official schedule needs when the events an attendee holds change. The pick for a slot
 * is written as itself and what's held beside it as an option, so:
 * - `added` go on and `removed` come off, each in the form it has (pick or option);
 * - `switched` changed between pick and option: the old entry comes off and the new one goes on;
 * - `changed` kept their role but say something else (a venue filled in, a time moved): the
 *   entry is replaced, if it was there.
 */
export type OfficialChanges = {
  added: Commitment[];
  removed: Commitment[];
  switched: Array<readonly [was: Commitment, now: Commitment]>;
  changed: Array<readonly [was: Commitment, now: Commitment]>;
};

const says = (c: Commitment) => [c.title, c.start, c.end, c.placeId, c.room ?? ''].join('|');

export function officialChanges(before: Commitment[], after: Commitment[]): OfficialChanges {
  const kept = after.flatMap((c) => {
    const was = before.find((b) => b.id === c.id);
    return was ? [[was, c] as const] : [];
  });
  return {
    added: after.filter((c) => !before.some((b) => b.id === c.id)),
    removed: before.filter((c) => !after.some((a) => a.id === c.id)),
    switched: kept.filter(([was, c]) => !!was.standby !== !!c.standby),
    changed: kept.filter(([was, c]) => !!was.standby === !!c.standby && says(was) !== says(c)),
  };
}
