import type { RateLimitStore } from '../../src/shared/middleware/rate-limit.js';

/** In-memory RateLimitStore for tests (no Redis). Set `down` to simulate an outage. */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly counts = new Map<string, number>();
  down = false;

  async hit(key: string, windowSeconds: number) {
    if (this.down) throw new Error('redis down');
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return { count, resetSeconds: windowSeconds };
  }

  reset(): void {
    this.counts.clear();
  }
}
