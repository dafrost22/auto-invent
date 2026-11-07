import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/commands';
import { testWorld } from './helpers';

const w = testWorld();

describe('agent commands', () => {
  it('adds a dinner at Wynn on Tuesday at 7pm', () => {
    const r = parseCommand('add dinner at Wynn 7pm Tue', w);
    expect(r.intent).toBe('add_commitment');
    if (r.intent !== 'add_commitment') return;
    expect(r.args).toMatchObject({ title: 'Dinner', date: '2026-12-01', start: '19:00', placeId: 'wynn', kind: 'event' });
  });

  it('understands a meeting with a time range', () => {
    const r = parseCommand('I have a customer meeting at Caesars Forum 2:30pm to 3:30pm on Wednesday', w);
    expect(r.intent).toBe('add_commitment');
    if (r.intent !== 'add_commitment') return;
    expect(r.args).toMatchObject({ date: '2026-12-02', start: '14:30', end: '15:30', placeId: 'caesars-forum', kind: 'meeting' });
  });

  it('parses running late, what now, full, level and walking commands', () => {
    expect(parseCommand("I'm running 20 min late", w)).toEqual({ intent: 'running_late', args: { minutes: 20 } });
    expect(parseCommand('what now?', w).intent).toBe('what_now');
    expect(parseCommand('this session is full', w).intent).toBe('session_full');
    expect(parseCommand('swap anything under 200-level', w)).toEqual({ intent: 'min_level', args: { level: 200 } });
    expect(parseCommand('more hands-on', w).intent).toBe('more_hands_on');
    expect(parseCommand('less walking please', w).intent).toBe('less_walking');
  });

  it('finds a meeting slot request', () => {
    const r = parseCommand('find 30 min for a meeting Tuesday afternoon', w);
    expect(r).toEqual({ intent: 'find_slot', args: { date: '2026-12-01', durationMin: 30, part: 'afternoon', placeId: null } });
  });
});

describe('keyword profile extraction', () => {
  it('matches service acronyms from parenthetical catalog names', async () => {
    const { extractProfileKeywords } = await import('../src/profile-extract');
    const { normalizeCatalog } = await import('../src/catalog');
    const { session } = await import('./helpers');
    const cat = normalizeCatalog(
      [session({ time: '09:00', venue: 'Venetian', services: ['Amazon Elastic Compute Cloud (Amazon EC2)', 'AWS Lambda'], topics: ['Compute'] })],
      w,
    );
    const p = extractProfileKeywords('Senior engineer running big EC2 fleets and some Lambda functions', cat);
    expect(p.services).toEqual(expect.arrayContaining(['Amazon Elastic Compute Cloud (Amazon EC2)', 'AWS Lambda']));
    expect(p.levels).toEqual([300, 400]);
  });
});
