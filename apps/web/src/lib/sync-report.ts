import type { AddedCommitment, RemovedFavorites, SyncResult } from './backend';

/**
 * What a write to the official schedule did, in the attendee's words. Counts come from what the
 * schedule accepted, never from what was sent: a block it refused is named, and so is one it
 * accepted that can't be seen there yet.
 */
type Report = { text: string; tone: 'ok' | 'warn' };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** “Walk to Wynn”, “Dinner” and 3 more */
function names(titles: string[]): string {
  const shown = titles.slice(0, 2).map((t) => `“${t}”`);
  const more = titles.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(' and ');
}

export function syncReport(r: SyncResult): Report {
  const failed = (op: string) => r.failures.filter((f) => f.op === op);
  const refused = failed('create-personal-time');
  const favorites = r.plan.favoritesToAdd.length - failed('favorite').length;
  const blocks = r.plan.personalTimeToCreate.length - refused.length;
  const outdated = r.plan.personalTimeToDelete.length - failed('delete-personal-time').length;
  const others = r.failures.length - refused.length;
  const unconfirmed = r.unconfirmed ?? [];
  const stale = r.plan.staleFavorites.length;

  // What was done, then what wasn't. Only what the sync set out to write is counted.
  const added = [r.plan.favoritesToAdd.length ? count(favorites, 'favorite') : '', r.plan.personalTimeToCreate.length ? count(blocks, 'travel and commitment block') : ''].filter(Boolean);
  const parts: string[] = [];
  if (added.length) parts.push(`added ${added.join(' and ')}`);
  if (outdated > 0) parts.push(`took off ${count(outdated, 'outdated block')} of its own`);
  const problems: string[] = [];
  if (refused.length) problems.push(`the re:Invent schedule refused ${refused.length}: ${names(refused.map((f) => f.id))}`);
  if (unconfirmed.length) problems.push(`${unconfirmed.length} not showing there yet: ${names(unconfirmed)}`);
  if (others) problems.push(`${count(others, 'other change')} failed`);
  if (!parts.length && !problems.length) parts.push(stale ? 'nothing to add' : 'nothing to change: your re:Invent schedule already matches your plan');

  const text = [...parts, ...problems].join('; ');
  const lead = r.simulated ? `Demo: ${text}` : `${text[0]!.toUpperCase()}${text.slice(1)}`;
  // A write only adds. Favorites that have left the plan are still there, and the attendee is told so.
  const kept = stale ? ` ${stale === 1 ? '1 favorite auto:Invent added is' : `${stale} favorites auto:Invent added are`} no longer in your plan; nothing was removed.` : '';
  return { text: `${lead}.${kept}`, tone: problems.length ? 'warn' : 'ok' };
}

/** After the attendee chose, one by one, which of those favorites to take off. */
export function removedReport(r: RemovedFavorites): Report {
  const n = r.removed.length;
  const failed = r.failures.length;
  const parts: string[] = [];
  if (n) parts.push(`${r.simulated ? 'Demo: removed' : 'Removed'} ${count(n, 'favorite')} from your ${r.simulated ? 'practice ' : ''}re:Invent schedule`);
  if (failed) {
    const what = !n && failed === 1 ? 'that favorite' : count(failed, 'favorite');
    const why = !n && r.failures[0]?.message ? `: ${r.failures[0].message}` : '';
    parts.push(`${n ? 'couldn’t' : 'Couldn’t'} remove ${what}${why}`);
  }
  const text = parts.join('; ') || 'Nothing was removed';
  return { text: /[.!?]$/.test(text) ? text : `${text}.`, tone: failed ? 'warn' : 'ok' };
}

export function addedReport(title: string, r: AddedCommitment): Report {
  if (r.simulated) return { text: `Demo: added “${title}” to your practice re:Invent schedule`, tone: 'ok' };
  if (r.confirmed === false) return { text: `Sent “${title}” to your re:Invent schedule, but it isn’t showing there yet. Check the official app in a minute.`, tone: 'warn' };
  return { text: `Added “${title}” to your re:Invent schedule (${r.via === 'mcp' ? 'via the Events MCP server' : 'via the REST API'})`, tone: 'ok' };
}
