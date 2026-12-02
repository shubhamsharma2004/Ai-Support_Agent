import OpenAI from 'openai';
import type {
  ChatCompletionFunctionTool,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import { env, type Env } from '../../config/env.js';
import { UpstreamError } from '../errors/index.js';
import { logger } from '../logger/logger.js';
import { withRetry } from '../utils/retry.js';
import { describeLlmError, isRetryableLlmError, retryAfterMs } from './errors.js';

export type ChatMessage = ChatCompletionMessageParam;
export type ToolSpec = ChatCompletionFunctionTool;

export interface ToolCall {
  id: string;
  name: string;
  /** JSON text exactly as the model produced it; it may be invalid and is validated later. */
  arguments: string;
  /**
   * Provider-specific fields of the tool call that must be sent back unchanged in the next
   * request. Gemini 3 models attach a "thought signature" (extra_content.google) to each
   * call and reject the follow-up request if it is missing.
   */
  extra?: Record<string, unknown>;
}

/** Splits a raw tool call from the API into the standard parts and any extra fields. */
function extraFields(raw: object, standardKeys: string[]): Record<string, unknown> | undefined {
  const extra = Object.fromEntries(
    Object.entries(raw).filter(([key, value]) => !standardKeys.includes(key) && value !== undefined),
  );
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/** Tool call in the OpenAI request format, with any provider extra fields put back. */
export function toApiToolCall(call: ToolCall) {
  return {
    ...call.extra,
    id: call.id,
    type: 'function' as const,
    function: { name: call.name, arguments: call.arguments },
  };
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** 'none' forces a text answer even when tools are offered. */
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
}

export interface ChatResult {
  content: string | null;
  toolCalls: ToolCall[];
  usage: LlmUsage;
  model: string;
  provider: string;
  finishReason: string | null;
}

/** What the agent depends on. Tests pass a scripted fake instead of a real provider. */
export interface LlmClient {
  complete(request: ChatRequest): Promise<ChatResult>;
  /**
   * Same result as complete(), but text is passed to onText as it arrives (token
   * streaming). Optional: callers fall back to complete() when a client can't stream.
   */
  stream?(request: ChatRequest, onText: (text: string) => void): Promise<ChatResult>;
}

export interface ChatProvider {
  name: string;
  model: string;
  client: OpenAI;
}

const DEFAULT_TEMPERATURE = 0.2; // low: support answers should be consistent, not creative

function estimateUsage(request: ChatRequest, completion: string): LlmUsage {
  const promptChars = JSON.stringify(request.messages).length;
  const promptTokens = Math.ceil(promptChars / 4);
  const completionTokens = Math.ceil(completion.length / 4);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}

/**
 * Calls the primary provider, retrying temporary failures with backoff. If it still fails,
 * the same request goes to the next provider (Gemini -> Groq). Only when every provider has
 * failed does the caller get an error, and it is a safe 502 without provider details.
 */
export class FallbackLlmClient implements LlmClient {
  constructor(
    private readonly providers: ChatProvider[],
    private readonly retry: { retries: number; baseDelayMs: number; maxDelayMs: number } = {
      retries: 2,
      baseDelayMs: 1_000,
      maxDelayMs: 10_000,
    },
    private readonly sleep?: (ms: number) => Promise<void>,
  ) {
    if (providers.length === 0) throw new Error('FallbackLlmClient needs at least one provider');
  }

  async complete(request: ChatRequest): Promise<ChatResult> {
    for (const [index, provider] of this.providers.entries()) {
      try {
        return await this.callProvider(provider, request);
      } catch (err) {
        const next = this.providers[index + 1];
        // Fall back on any failure, not only 429/5xx: a revoked key or a retired model
        // on the primary is exactly when a second provider keeps the product working.
        logger.warn(
          { provider: provider.name, reason: describeLlmError(err), fallback: next?.name },
          'LLM provider failed',
        );
        if (!next) {
          throw new UpstreamError('The AI model is temporarily unavailable, please try again shortly');
        }
      }
    }
    throw new Error('unreachable');
  }

  /**
   * Streaming version. Retry and fallback work the same way, but only until the first piece
   * of text has been passed on: after that the customer has seen part of an answer, and
   * starting over with another provider would show them a mixed reply.
   */
  async stream(request: ChatRequest, onText: (text: string) => void): Promise<ChatResult> {
    const state = { emitted: false };
    for (const [index, provider] of this.providers.entries()) {
      try {
        return await this.streamProvider(provider, request, onText, state);
      } catch (err) {
        const next = this.providers[index + 1];
        logger.warn(
          { provider: provider.name, reason: describeLlmError(err), fallback: next?.name, midStream: state.emitted },
          'LLM provider failed while streaming',
        );
        if (!next || state.emitted) {
          throw new UpstreamError('The AI model is temporarily unavailable, please try again shortly');
        }
      }
    }
    throw new Error('unreachable');
  }

  private requestBody(provider: ChatProvider, request: ChatRequest) {
    const hasTools = (request.tools?.length ?? 0) > 0;
    return {
      model: provider.model,
      messages: request.messages,
      temperature: request.temperature ?? DEFAULT_TEMPERATURE,
      ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      ...(hasTools ? { tools: request.tools, tool_choice: request.toolChoice ?? 'auto' } : {}),
    };
  }

  private retryOptions(provider: ChatProvider) {
    return {
      ...this.retry,
      shouldRetry: isRetryableLlmError,
      delayFromError: retryAfterMs,
      ...(this.sleep ? { sleep: this.sleep } : {}),
      onRetry: ({ attempt, delayMs, err }: { attempt: number; delayMs: number; err: unknown }) =>
        logger.warn(
          { provider: provider.name, attempt, delayMs, reason: describeLlmError(err) },
          'LLM call failed, retrying',
        ),
    };
  }

  private async streamProvider(
    provider: ChatProvider,
    request: ChatRequest,
    onText: (text: string) => void,
    state: { emitted: boolean },
  ): Promise<ChatResult> {
    // Retrying covers opening the stream; a failure halfway through goes to stream().
    const stream = await withRetry(
      () =>
        provider.client.chat.completions.create({
          ...this.requestBody(provider, request),
          stream: true,
        }),
      this.retryOptions(provider),
    );

    let content = '';
    let model = provider.model;
    let finishReason: string | null = null;
    let usage: LlmUsage | undefined;
    // Tool calls arrive in fragments (name first, then the arguments JSON in pieces),
    // keyed by their index in the response.
    const calls = new Map<number, ToolCall>();

    for await (const chunk of stream) {
      if (chunk.model) model = chunk.model;
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens,
        };
      }
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.delta.content) {
        content += choice.delta.content;
        state.emitted = true;
        onText(choice.delta.content);
      }
      for (const fragment of choice.delta.tool_calls ?? []) {
        const call = calls.get(fragment.index) ?? { id: '', name: '', arguments: '' };
        if (fragment.id) call.id = fragment.id;
        if (fragment.function?.name) call.name += fragment.function.name;
        if (fragment.function?.arguments) call.arguments += fragment.function.arguments;
        const extra = extraFields(fragment, ['index', 'id', 'type', 'function']);
        if (extra) call.extra = { ...call.extra, ...extra };
        calls.set(fragment.index, call);
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    return {
      content: content || null,
      toolCalls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call),
      // Not every OpenAI-compatible provider reports usage when streaming; then we
      // estimate it (~4 characters per token) so usage tracking never silently shows zero.
      usage: usage ?? estimateUsage(request, content),
      model,
      provider: provider.name,
      finishReason,
    };
  }

  private async callProvider(provider: ChatProvider, request: ChatRequest): Promise<ChatResult> {
    const response = await withRetry(
      () => provider.client.chat.completions.create(this.requestBody(provider, request)),
      this.retryOptions(provider),
    );

    const choice = response.choices[0];
    if (!choice) throw new Error(`${provider.name} returned no choices`);

    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).flatMap((call) => {
      if (call.type !== 'function') return [];
      const extra = extraFields(call, ['id', 'type', 'function']);
      return [
        {
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
          ...(extra ? { extra } : {}),
        },
      ];
    });

    return {
      content: choice.message.content ?? null,
      toolCalls,
      usage: {
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
        totalTokens: response.usage?.total_tokens ?? 0,
      },
      model: response.model || provider.model,
      provider: provider.name,
      finishReason: choice.finish_reason ?? null,
    };
  }
}

export function createLlmClient(config: Env = env): LlmClient {
  const makeClient = (baseURL: string, apiKey: string) =>
    // SDK retries off: retry policy lives in withRetry so it's visible and logged in one place.
    new OpenAI({ baseURL, apiKey, maxRetries: 0, timeout: 30_000 });

  const providers: ChatProvider[] = [
    {
      name: 'primary',
      model: config.LLM_MODEL,
      client: makeClient(config.LLM_BASE_URL, config.LLM_API_KEY),
    },
  ];
  // env.ts guarantees that when the fallback key is set, the URL and model are set too.
  if (config.FALLBACK_LLM_API_KEY && config.FALLBACK_LLM_BASE_URL && config.FALLBACK_LLM_MODEL) {
    providers.push({
      name: 'fallback',
      model: config.FALLBACK_LLM_MODEL,
      client: makeClient(config.FALLBACK_LLM_BASE_URL, config.FALLBACK_LLM_API_KEY),
    });
  }
  return new FallbackLlmClient(providers);
}
