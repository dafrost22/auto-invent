import { describe, expect, it } from 'vitest';
import type { BulkResult } from '../src/api/types';
import { normalizeCatalog } from '../src/catalog';
import { defaultPlanRequest } from '../src/plan-types';
import { emptyProfile } from '../src/profile';
import { reservationList, reservePlan, type ReservationSlot } from '../src/reserve';
import { scoreCatalog } from '../src/scoring';
import { PlanContext, planWeek } from '../src/solver';
import { session, testWorld } from './helpers';

const w = testWorld();

describe('reservation day', () => {
  it('orders must-sees first, then the formats that fill fastest, and skips walk-ups', () => {
    const raw = [
      session({ id: 'BRK', time: '09:00', venue: 'Venetian', type: 'Breakout session' }),
      session({ id: 'WKS', time: '13:00', venue: 'Venetian', type: 'Workshop', length: 120 }),
      session({ id: 'LGT', time: '15:30', venue: 'Venetian', type: 'Lightning talk', length: 20, seat: 'walkUp' }),
      session({ id: 'CHK', time: '16:00', venue: 'Venetian', type: 'Chalk talk' }),
    ];
    const catalog = normalizeCatalog(raw, w);
    const scores = scoreCatalog(catalog.sessions, { ...emptyProfile(), services: ['AWS Lambda'] });
    const week = planWeek(new PlanContext(w, catalog, scores, defaultPlanRequest({ days: ['2026-11-30'], hotelId: 'venetian', anchors: ['BRK'], maxSessionsPerDay: 6 })));
    const list = reservationList(week, catalog, scores);
    expect(list.map((s) => s.sessionId)).toEqual(['BRK', 'WKS', 'CHK']);
    expect(list[0]!.why).toBe('Must-see');
  });

  it('leaves out sessions that take no reservations once seating is open', () => {
    const raw = [session({ id: 'OPEN', time: '09:00', venue: 'Venetian' }), { ...session({ id: 'FINALE', time: '13:00', venue: 'Venetian' }), isReservable: false }];
    const catalog = normalizeCatalog(raw, w);
    const scores = scoreCatalog(catalog.sessions, { ...emptyProfile(), services: ['AWS Lambda'] });
    const week = planWeek(new PlanContext(w, catalog, scores, defaultPlanRequest({ days: ['2026-11-30'], hotelId: 'venetian', anchors: ['OPEN', 'FINALE'] })));
    expect(reservationList(week, catalog, scores).map((s) => s.sessionId)).toEqual(['OPEN']);
  });

  const slots: ReservationSlot[] = [
    { sessionId: 'A', backups: ['A2', 'A3'], date: 'd', start: 1, priority: 3, why: '' },
    { sessionId: 'B', backups: [], date: 'd', start: 2, priority: 2, why: '' },
    { sessionId: 'C', backups: ['C2'], date: 'd', start: 3, priority: 1, why: '' },
  ];

  it('falls back to Plan B when a session is full, and reports every slot', async () => {
    const calls: string[][] = [];
    const reserve = async (ids: string[]): Promise<BulkResult> => {
      calls.push(ids);
      const full = new Set(['A', 'A2', 'C']);
      return {
        successful: ids.filter((i) => !full.has(i) && i !== 'B'),
        failed: [
          ...ids.filter((i) => full.has(i)).map((sessionId) => ({ sessionId, code: 'sessionFull' as const })),
          ...ids.filter((i) => i === 'B').map((sessionId) => ({ sessionId, code: 'alreadyScheduled' as const })),
        ],
      };
    };
    const run = await reservePlan(slots, reserve, () => false);
    expect(run.closed).toBe(false);
    expect(calls[0]).toEqual(['A', 'B', 'C']);
    const by = Object.fromEntries(run.results.map((r) => [r.sessionId, r]));
    expect(by.A).toMatchObject({ outcome: 'backup', reservedId: 'A3', tried: ['A', 'A2', 'A3'] });
    expect(by.B).toMatchObject({ outcome: 'already' });
    expect(by.C).toMatchObject({ outcome: 'backup', reservedId: 'C2' });
  });

  it('sends at most 10 sessions per request', async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ sessionId: `S${i}`, backups: [], date: 'd', start: i, priority: 0, why: '' }));
    const sizes: number[] = [];
    await reservePlan(many, async (ids) => (sizes.push(ids.length), { successful: ids, failed: [] }), () => false);
    expect(sizes).toEqual([10, 10, 3]);
  });

  it('stops cleanly when reservations are closed through the API', async () => {
    const closed = Object.assign(new Error('closed'), { kind: 'operationClosed' });
    const run = await reservePlan(slots, async () => Promise.reject(closed), (e) => (e as { kind?: string }).kind === 'operationClosed');
    expect(run.closed).toBe(true);
    expect(run.message).toMatch(/October 8/);
  });
});
