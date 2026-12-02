import { describe, expect, it, vi } from 'vitest';
import { backoffDelay, withRetry } from '../retry.js';

const noSleep = () => Promise.resolve();
const base = { retries: 3, baseDelayMs: 100, maxDelayMs: 1_000, sleep: noSleep };

describe('withRetry', () => {
  it('retries retryable errors until the call succeeds', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('429'))
      .mockRejectedValueOnce(new Error('429'))
      .mockResolvedValue('ok');
    await expect(withRetry(fn, { ...base, shouldRetry: () => true })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('stops immediately on a non-retryable error', async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('401'));
    await expect(withRetry(fn, { ...base, shouldRetry: () => false })).rejects.toThrow('401');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the configured number of retries and throws the last error', async () => {
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('still down'));
    await expect(withRetry(fn, { ...base, shouldRetry: () => true })).rejects.toThrow('still down');
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('prefers the delay the server asked for, capped at maxDelayMs', async () => {
    const sleep = vi.fn((_ms: number) => noSleep());
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('a'))
      .mockRejectedValueOnce(new Error('b'))
      .mockResolvedValue('ok');
    const delays = [250, 60_000];
    await withRetry(fn, {
      ...base,
      sleep,
      shouldRetry: () => true,
      delayFromError: () => delays.shift(),
    });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([250, 1_000]);
  });
});

describe('backoffDelay', () => {
  it('grows exponentially with jitter between 50% and 100%, up to the cap', () => {
    for (let i = 0; i < 50; i++) {
      const third = backoffDelay(2, 100, 10_000); // 400ms before jitter
      expect(third).toBeGreaterThanOrEqual(200);
      expect(third).toBeLessThanOrEqual(400);
      expect(backoffDelay(20, 100, 10_000)).toBeLessThanOrEqual(10_000);
    }
  });
});
