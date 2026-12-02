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
}

export interface ChatProvider {
  name: string;
  model: string;
  client: OpenAI;
}

const DEFAULT_TEMPERATURE = 0.2; // low: support answers should be consistent, not creative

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

  private async callProvider(provider: ChatProvider, request: ChatRequest): Promise<ChatResult> {
    const hasTools = (request.tools?.length ?? 0) > 0;
    const response = await withRetry(
      () =>
        provider.client.chat.completions.create({
          model: provider.model,
          messages: request.messages,
          temperature: request.temperature ?? DEFAULT_TEMPERATURE,
          ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
          ...(hasTools ? { tools: request.tools, tool_choice: request.toolChoice ?? 'auto' } : {}),
        }),
      {
        ...this.retry,
        shouldRetry: isRetryableLlmError,
        delayFromError: retryAfterMs,
        ...(this.sleep ? { sleep: this.sleep } : {}),
        onRetry: ({ attempt, delayMs, err }) =>
          logger.warn(
            { provider: provider.name, attempt, delayMs, reason: describeLlmError(err) },
            'LLM call failed, retrying',
          ),
      },
    );

    const choice = response.choices[0];
    if (!choice) throw new Error(`${provider.name} returned no choices`);

    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).flatMap((call) =>
      call.type === 'function'
        ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }]
        : [],
    );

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
