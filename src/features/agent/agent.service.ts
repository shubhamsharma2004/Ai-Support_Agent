import type { Citation } from '../../shared/db/schema.js';
import {
  toApiToolCall,
  type ChatMessage,
  type LlmClient,
  type LlmUsage,
} from '../../shared/llm/chat.js';
import { logger } from '../../shared/logger/logger.js';
import { getLlmClient } from '../../shared/llm/providers.js';
import { toolsService, type ToolsService } from '../tools/tools.service.js';
import { detectPromptInjection, finalizeReply } from './agent.guardrails.js';
import { buildSummaryMessage, buildSystemPrompt, INJECTION_REMINDER } from './agent.prompts.js';
import type {
  AgentInput,
  AgentResult,
  AgentRunOptions,
  AgentStep,
  ToolUse,
} from './agent.types.js';

export const MAX_ITERATIONS = 5;

const addUsage = (a: LlmUsage, b: LlmUsage): LlmUsage => ({
  promptTokens: a.promptTokens + b.promptTokens,
  completionTokens: a.completionTokens + b.completionTokens,
  totalTokens: a.totalTokens + b.totalTokens,
});

/**
 * Search returns every chunk above the threshold, but an answer usually uses only some of
 * them. The prompt asks the model to name its sources, so the citations are narrowed to
 * the documents the reply names. If it names none, all retrieved sources are kept.
 */
export function citedInReply(reply: string, citations: Citation[]): Citation[] {
  const text = reply.toLowerCase();
  const named = citations.filter((c) => text.includes(c.documentName.toLowerCase()));
  return named.length > 0 ? named : citations;
}

export interface AgentDeps {
  /** A getter, so the LLM client is only created when the agent first runs. */
  getLlm: () => LlmClient;
  tools: ToolsService;
  maxIterations?: number;
}

export function createAgent(deps: AgentDeps) {
  const maxIterations = deps.maxIterations ?? MAX_ITERATIONS;

  return {
    /**
     * One customer turn. The LLM decides what to do: answer, ask a clarifying question,
     * or call tools. We execute the tools it asks for, append their results, and call it
     * again until it answers in text, at most `maxIterations` LLM calls. The last call is
     * made with tool_choice "none", which forces a text answer, so the loop always ends
     * with a reply.
     */
    async run(input: AgentInput, options: AgentRunOptions = {}): Promise<AgentResult> {
      const llm = deps.getLlm();
      const { onEvent } = options;
      const flags: string[] = [];
      const suspicious = detectPromptInjection(input.userMessage);
      if (suspicious) {
        flags.push('possible_prompt_injection');
        logger.warn({ orgId: input.orgId, conversationId: input.conversationId }, 'possible prompt injection in user message');
      }

      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: buildSystemPrompt({
            orgName: input.orgName,
            orgPrompt: input.systemPrompt.content,
            customer: input.customer,
          }),
        },
        ...(input.summary ? [buildSummaryMessage(input.summary)] : []),
        ...input.history,
        { role: 'user', content: input.userMessage },
        ...(suspicious ? [INJECTION_REMINDER] : []),
      ];

      const toolContext = {
        orgId: input.orgId,
        conversationId: input.conversationId,
        customerId: input.customer.id,
        knowledgeBaseIds: input.knowledgeBaseIds,
      };
      const steps: AgentStep[] = [];
      const toolsUsed: ToolUse[] = [];
      const citations = new Map<string, Citation>();
      let usage: LlmUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      let escalated = false;

      for (let iteration = 1; iteration <= maxIterations; iteration++) {
        const lastChance = iteration === maxIterations;
        const request = {
          messages,
          tools: deps.tools.specs(),
          toolChoice: lastChance ? ('none' as const) : ('auto' as const),
        };
        // With a listener and a streaming-capable client, text is forwarded as it arrives.
        let streamed = false;
        const response =
          onEvent && llm.stream
            ? await llm.stream(request, (text) => {
                streamed = true;
                onEvent({ type: 'delta', text });
              })
            : await llm.complete(request);
        usage = addUsage(usage, response.usage);

        // No tool calls (or no more turns allowed): this is the answer.
        if (response.toolCalls.length === 0 || lastChance) {
          const reply = finalizeReply(response.content);
          // e.g. a non-streaming client, or the fallback reply: still deliver the text.
          if (onEvent && !streamed) onEvent({ type: 'delta', text: reply });
          const used = citedInReply(reply, [...citations.values()]);
          steps.push({
            role: 'assistant',
            content: reply,
            citations: used,
            model: response.model,
            usage: response.usage,
            promptVersion: input.systemPrompt.version,
          });
          return {
            reply,
            citations: used,
            toolsUsed,
            usage,
            steps,
            escalated,
            promptVersion: input.systemPrompt.version,
            iterations: iteration,
            flags,
          };
        }

        // The assistant message that requested the tools must precede their results.
        const toolCalls = response.toolCalls.map((call) => ({ ...call }));
        messages.push({
          role: 'assistant',
          content: response.content,
          tool_calls: toolCalls.map(toApiToolCall),
        });
        steps.push({
          role: 'assistant',
          content: response.content,
          toolCalls,
          model: response.model,
          usage: response.usage,
          promptVersion: input.systemPrompt.version,
        });

        // Sequential on purpose: side effects (tickets) happen in the order the model chose.
        for (const call of toolCalls) {
          onEvent?.({ type: 'tool_call', name: call.name });
          const execution = await deps.tools.execute(call, toolContext);
          onEvent?.({ type: 'tool_result', name: call.name, ok: execution.ok });
          toolsUsed.push({ name: call.name, ok: execution.ok, deduplicated: execution.deduplicated });
          for (const citation of execution.citations) citations.set(citation.chunkId, citation);
          escalated ||= execution.escalated;

          const content = JSON.stringify(execution.output);
          messages.push({ role: 'tool', tool_call_id: call.id, content });
          steps.push({ role: 'tool', content, toolCallId: call.id, toolName: call.name });
        }
      }

      throw new Error('agent loop ended without a reply'); // unreachable: the last iteration returns
    },
  };
}

export type Agent = ReturnType<typeof createAgent>;

export const agentService: Agent = createAgent({ getLlm: getLlmClient, tools: toolsService });
