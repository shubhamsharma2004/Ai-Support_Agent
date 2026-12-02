import OpenAI from 'openai';

// Helpers for errors thrown by the openai SDK, which we use for every provider
// (Gemini, Groq and Ollama all expose OpenAI-compatible endpoints).

/**
 * Worth retrying: rate limits (429), timeouts, server errors and network failures.
 * Not worth retrying: 400/401/403/404, because a bad request or a wrong API key or
 * model name fails the same way every time.
 */
export function isRetryableLlmError(err: unknown): boolean {
  if (err instanceof OpenAI.APIConnectionError) return true; // includes timeouts
  if (err instanceof OpenAI.APIError) {
    const status = err.status;
    return status === undefined || status === 408 || status === 429 || status >= 500;
  }
  return false;
}

/** Milliseconds from a Retry-After header (seconds), when the provider sends one. */
export function retryAfterMs(err: unknown): number | undefined {
  if (!(err instanceof OpenAI.APIError) || !err.headers) return undefined;
  const value = err.headers.get('retry-after');
  const seconds = value === null ? Number.NaN : Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

/** Short description that is safe to store or show: never contains the API key or the response body. */
export function describeLlmError(err: unknown): string {
  if (err instanceof OpenAI.APIError && err.status !== undefined) {
    return `provider returned HTTP ${err.status}`;
  }
  if (err instanceof OpenAI.APIConnectionError) return 'could not reach the provider';
  return 'unexpected provider error';
}
