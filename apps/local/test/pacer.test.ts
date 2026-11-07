import { describe, expect, it } from 'vitest';
import { MinutePacer } from '../src/pacer';

describe('MinutePacer', () => {
  it('lets 30 sessions through at once, then waits out the minute for the next batch', async () => {
    let t = 0;
    const waits: number[] = [];
    const pacer = new MinutePacer(30, () => t, async (ms) => {
      waits.push(ms);
      t += ms;
    }, 1000);
    await pacer.take(10);
    await pacer.take(10);
    await pacer.take(10);
    expect(waits).toEqual([]);
    await pacer.take(10);
    expect(waits).toEqual([61_000]);
    expect(t).toBe(61_000);
  });

  it('refuses a batch bigger than the quota', async () => {
    await expect(new MinutePacer(30).take(31)).rejects.toThrow(/quota/);
  });
});
