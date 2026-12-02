import { sha256Hex } from '../../shared/utils/crypto.js';

/**
 * Canonical form of tool arguments: object keys sorted, strings trimmed, whitespace
 * collapsed and lower-cased. The LLM often repeats a call with trivial differences
 * ("Broken screen " vs "broken screen", or keys in another order); these must count
 * as the same call.
 */
export function normalizeArgs(value: unknown): unknown {
  if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (Array.isArray(value)) return value.map(normalizeArgs);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, normalizeArgs((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** idempotency key = hash(conversation id + tool name + normalized arguments). */
export function idempotencyKey(conversationId: string, toolName: string, args: unknown): string {
  return sha256Hex(JSON.stringify([conversationId, toolName, normalizeArgs(args)]));
}
