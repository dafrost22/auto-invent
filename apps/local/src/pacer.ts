/**
 * Keeps a per-minute quota that counts sessions, not requests (AssociateFavorites and
 * ReserveSessions allow 30 sessions a minute per attendee). Waits before a batch that would
 * go over, so a large sync paces itself instead of leaning on 429 retries.
 */
export class MinutePacer {
  private sent: Array<{ at: number; n: number }> = [];

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    /** Slack for clock differences between us and the API's window. */
    private readonly marginMs = 1000,
  ) {}

  async take(n: number): Promise<void> {
    if (n > this.perMinute) throw new Error(`A batch of ${n} is over the ${this.perMinute}-per-minute quota`);
    for (;;) {
      const t = this.now();
      this.sent = this.sent.filter((x) => t - x.at < 60_000 + this.marginMs);
      const used = this.sent.reduce((a, x) => a + x.n, 0);
      if (used + n <= this.perMinute) {
        this.sent.push({ at: t, n });
        return;
      }
      await this.sleep(this.sent[0]!.at + 60_000 + this.marginMs - t);
    }
  }
}
