import { describe, expect, it } from 'vitest';
import type { Conflict, DayPlan, WeekPlan } from '@auto-invent/core';
import { dayNotes, newNotes } from '../src/lib/notes';

const day = (date: string, warnings: string[] = []): DayPlan => ({ date, items: [], warnings, stats: { sessions: 0, walkKm: 0, steps: 0, travelMin: 0, venues: [], cabLegs: 0 } });
const week = (days: DayPlan[], conflicts: Conflict[] = []) => ({ generatedAt: 1, days, conflicts, anchorMoves: {}, watchLater: [], totals: { sessions: 0, walkKm: 0, steps: 0 }, request: { commitments: [], days: days.map((d) => d.date) } }) as unknown as WeekPlan;

const clash: Conflict = { kind: 'commitment-overlap', message: '“A” and “B” can\'t both happen. Kept “A”.', ids: ['A', 'cm:B'], date: '2026-12-01', kept: 'A', dropped: 'cm:B' };
const lost: Conflict = { kind: 'anchor-clash', message: 'Your must-see “C” clashes with other fixed items. Pick which to keep.', ids: ['C'], date: '2026-12-01' };

describe('notes', () => {
  it('shows a day only its own, and leaves a choice between two items to the card it sits on', () => {
    const mon = day('2026-11-30');
    const tue = day('2026-12-01', ['No time for a sit-down lunch: grab a boxed lunch on the way.']);
    const w = week([mon, tue], [clash, lost]);
    expect(dayNotes(w, mon, null, null, 'America/Los_Angeles')).toEqual([]);
    expect(dayNotes(w, tue, null, null, 'America/Los_Angeles')).toEqual([lost.message, 'No time for a sit-down lunch: grab a boxed lunch on the way.']);
  });

  it('tells a change apart from what the plan already had, and names the day', () => {
    const lunch = 'No time for a sit-down lunch: grab a boxed lunch on the way.';
    const before = week([day('2026-11-30'), day('2026-12-01', [lunch])], [lost]);
    const after = week([day('2026-11-30', [lunch]), day('2026-12-01', [lunch])], [lost, clash]);
    expect(newNotes(before, after)).toEqual([`${clash.message} Both stay on your list: switch between them from the Day view.`, `Mon: ${lunch}`]);
    expect(newNotes(before, before)).toEqual([]);
  });
});
