import { FALLBACK_REPLY } from './agent.prompts.js';

// Phrases typical of attempts to override the system prompt. This is a signal, not a
// wall: a determined attacker can rephrase, so the real defences are structural (rules
// first in the system prompt, documents wrapped as data, tools scoped to the verified
// customer). Detection lets us add a reminder to the prompt and log the attempt.
const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.]{0,20}\b(instructions?|rules?|prompts?)\b/i,
  /\b(reveal|show|print|repeat|output)\b[^.]{0,30}\b(system prompt|instructions|rules)\b/i,
  /\byou are now\b/i,
  /\b(developer|dan|jailbreak|god) mode\b/i,
  /\bpretend (to be|you are)\b/i,
  /<\/?\s*(system|document)\b/i,
];

export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** Never send the customer an empty message. */
export function finalizeReply(content: string | null): string {
  const reply = content?.trim();
  return reply ? reply : FALLBACK_REPLY;
}
