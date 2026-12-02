import { describe, expect, it } from 'vitest';
import { toChatMessages, windowStart } from '../conversations.memory.js';
import type { MessageRow } from '../conversations.types.js';

let seq = 0;
function row(role: MessageRow['role'], extra: Partial<MessageRow> = {}): MessageRow {
  seq++;
  return {
    id: `m${seq}`,
    seq,
    orgId: 'org',
    conversationId: 'conv',
    role,
    content: `${role} ${seq}`,
    toolCalls: null,
    toolCallId: null,
    toolName: null,
    citations: null,
    model: null,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    promptVersion: null,
    createdAt: new Date(),
    ...extra,
  };
}

// Turn 1: user, assistant(tool call), tool, assistant. Turn 2: user, assistant.
const turn = () => [
  row('user'),
  row('assistant', { content: null, toolCalls: [{ id: 'c1', name: 'get_order_status', arguments: '{}' }] }),
  row('tool', { toolCallId: 'c1', toolName: 'get_order_status' }),
  row('assistant'),
];

describe('windowStart', () => {
  it('keeps everything when the history fits', () => {
    const rows = [...turn(), row('user'), row('assistant')];
    expect(windowStart(rows, 10)).toBe(0);
  });

  it('moves the window forward to a user message so no tool result loses its call', () => {
    const rows = [...turn(), row('user'), row('assistant')];
    // The last 5 messages would start at the assistant tool call of turn 1.
    const start = windowStart(rows, 5);
    expect(rows[start]!.role).toBe('user');
    expect(start).toBe(4);
  });

  it('returns an empty window when no user message is inside it', () => {
    const rows = turn();
    expect(windowStart(rows, 2)).toBe(rows.length);
  });
});

describe('toChatMessages', () => {
  it('replays tool calls and results in the OpenAI format', () => {
    const messages = toChatMessages([...turn(), row('system')]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }],
    });
    expect(messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(messages[3]).not.toHaveProperty('tool_calls');
  });

  it('replays stored provider extras such as Gemini thought signatures', () => {
    const extra = { extra_content: { google: { thought_signature: 'sig' } } };
    const [message] = toChatMessages([
      row('assistant', { content: null, toolCalls: [{ id: 'c9', name: 'get_order_status', arguments: '{}', extra }] }),
    ]);
    expect(message).toMatchObject({ tool_calls: [{ id: 'c9', extra_content: extra.extra_content }] });
  });
});
