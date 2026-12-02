export interface RetryOptions {
  /** Extra attempts after the first one. retries: 3 = up to 4 calls in total. */
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  shouldRetry: (err: unknown) => boolean;
  /** Server-requested wait (e.g. a Retry-After header) takes priority over the backoff. */
  delayFromError?: (err: unknown) => number | undefined;
  onRetry?: (info: { err: unknown; attempt: number; delayMs: number }) => void;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Exponential backoff with jitter: 1x, 2x, 4x ... the base delay, each randomised between
 * 50% and 100%. The randomness stops many clients that failed together (e.g. on a 429)
 * from all retrying at the same moment and failing together again.
 */
export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  return Math.round(exponential / 2 + (Math.random() * exponential) / 2);
}

export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= options.retries || !options.shouldRetry(err)) throw err;
      const requested = options.delayFromError?.(err);
      const delayMs = Math.min(
        options.maxDelayMs,
        requested ?? backoffDelay(attempt, options.baseDelayMs, options.maxDelayMs),
      );
      options.onRetry?.({ err, attempt: attempt + 1, delayMs });
      await sleep(delayMs);
    }
  }
}
