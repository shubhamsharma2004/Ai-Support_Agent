import { describe, expect, it } from 'vitest';
import { idempotencyKey, normalizeArgs } from '../tools.idempotency.js';

describe('idempotency keys', () => {
  it('normalizes key order, case and whitespace', () => {
    expect(normalizeArgs({ subject: '  Broken   Screen ', priority: 'HIGH' })).toEqual({
      priority: 'high',
      subject: 'broken screen',
    });
  });

  it('gives trivially different calls the same key', () => {
    const a = idempotencyKey('conv-1', 'create_support_ticket', {
      subject: 'Broken screen',
      description: 'Arrived cracked',
    });
    const b = idempotencyKey('conv-1', 'create_support_ticket', {
      description: ' arrived  CRACKED ',
      subject: 'broken screen',
    });
    expect(a).toBe(b);
  });

  it('gives different keys for a different conversation, tool or content', () => {
    const args = { subject: 'Broken screen', description: 'Arrived cracked' };
    const base = idempotencyKey('conv-1', 'create_support_ticket', args);
    expect(idempotencyKey('conv-2', 'create_support_ticket', args)).not.toBe(base);
    expect(idempotencyKey('conv-1', 'escalate_to_human', args)).not.toBe(base);
    expect(
      idempotencyKey('conv-1', 'create_support_ticket', { ...args, description: 'Missing item' }),
    ).not.toBe(base);
  });
});
