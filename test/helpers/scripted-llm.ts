import type { ChatRequest, ChatResult, LlmClient } from '../../src/shared/llm/chat.js';

type Step = Partial<ChatResult> | ((request: ChatRequest) => Partial<ChatResult>);

/**
 * Fake LLM that returns pre-written responses in order and records every request, so tests
 * can check both what the agent does with a response and what it sent to the model.
 */
export class ScriptedLlm implements LlmClient {
  readonly requests: ChatRequest[] = [];

  constructor(private readonly script: Step[]) {}

  async complete(request: ChatRequest): Promise<ChatResult> {
    // Copy the messages: the agent keeps appending to the same array after this call.
    this.requests.push({ ...request, messages: structuredClone(request.messages) });
    const step = this.script.shift();
    if (!step) throw new Error('ScriptedLlm: no scripted response left');
    const partial = typeof step === 'function' ? step(request) : step;
    return {
      content: null,
      toolCalls: [],
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      model: 'scripted-model',
      provider: 'primary',
      finishReason: 'stop',
      ...partial,
    };
  }

  get remaining(): number {
    return this.script.length;
  }
}

let callCounter = 0;

/** A response in which the model asks for one tool call. */
export function toolCallStep(name: string, args: object = {}, id = `call_${++callCounter}`) {
  return { toolCalls: [{ id, name, arguments: JSON.stringify(args) }] };
}

export function replyStep(content: string) {
  return { content };
}

/** An LLM that answers every request with the same text. */
export function alwaysReply(content: string): LlmClient {
  return {
    complete: async () => ({
      content,
      toolCalls: [],
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      model: 'scripted-model',
      provider: 'primary',
      finishReason: 'stop',
    }),
  };
}
