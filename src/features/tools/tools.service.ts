import { z } from 'zod';
import { AppError, formatZodIssues } from '../../shared/errors/index.js';
import type { ToolCall, ToolSpec } from '../../shared/llm/chat.js';
import { logger } from '../../shared/logger/logger.js';
import { idempotencyKey } from './tools.idempotency.js';
import { TOOLS } from './tools.registry.js';
import { toolsRepository as repo } from './tools.repository.js';
import type {
  ToolContext,
  ToolDefinition,
  ToolExecution,
  ToolHandlerResult,
  ToolOutput,
} from './tools.types.js';

/** Zod schema -> JSON Schema the LLM understands (OpenAPI 3.0 flavour, which Gemini accepts). */
function toToolSpec(tool: ToolDefinition): ToolSpec {
  const parameters = z.toJSONSchema(tool.schema, { target: 'openapi-3.0', io: 'input' });
  const hasParameters = Object.keys(parameters.properties ?? {}).length > 0;
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      ...(hasParameters ? { parameters: parameters as Record<string, unknown> } : {}),
    },
  };
}

function failure(code: string, message: string, details?: unknown): ToolOutput {
  return { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } };
}

export interface ToolsService {
  specs(): ToolSpec[];
  execute(call: ToolCall, context: ToolContext): Promise<ToolExecution>;
}

export function createToolsService(tools: readonly ToolDefinition[]): ToolsService {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const specs = tools.map(toToolSpec);

  /** Runs the handler; any error becomes a structured result instead of an exception. */
  async function runHandler(
    tool: ToolDefinition,
    args: unknown,
    context: ToolContext,
  ): Promise<{ output: ToolOutput; result?: ToolHandlerResult }> {
    try {
      const result = await tool.handler(args as never, context);
      return { output: { ok: true, data: result.data }, result };
    } catch (err) {
      if (err instanceof AppError && err.statusCode < 500) {
        // Expected outcomes like "order not found": the message is written for users.
        return { output: failure(err.code, err.message) };
      }
      logger.error({ err, tool: tool.name, orgId: context.orgId }, 'tool handler failed');
      return { output: failure('TOOL_FAILED', 'The tool failed unexpectedly. Try again or escalate to a human.') };
    }
  }

  return {
    specs: () => specs,

    /**
     * Executes one tool call from the LLM. It never throws for bad input or tool errors:
     * the problem goes back to the model as { ok: false, error }, so the model can fix
     * its arguments, ask the customer, or apologise, instead of the chat request crashing.
     */
    async execute(call, context) {
      const base = { toolCallId: call.id, name: call.name, deduplicated: false, citations: [], escalated: false };
      const tool = byName.get(call.name);
      if (!tool) {
        return { ...base, ok: false, output: failure('UNKNOWN_TOOL', `There is no tool named "${call.name}"`) };
      }

      let rawArgs: unknown;
      try {
        rawArgs = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
      } catch {
        return { ...base, ok: false, output: failure('INVALID_ARGUMENTS', 'Arguments are not valid JSON') };
      }
      const parsed = tool.schema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          ...base,
          ok: false,
          output: failure('INVALID_ARGUMENTS', 'Arguments do not match the tool schema', formatZodIssues(parsed.error.issues)),
        };
      }

      if (!tool.idempotent) {
        const { output, result } = await runHandler(tool, parsed.data, context);
        return {
          ...base,
          ok: output.ok,
          output,
          citations: result?.citations ?? [],
          escalated: result?.escalated ?? false,
        };
      }

      // Side-effecting tool: claim the idempotency key first, run once, store the result.
      const key = idempotencyKey(context.conversationId, tool.name, parsed.data);
      const claim = await repo.claim({
        orgId: context.orgId,
        conversationId: context.conversationId,
        toolName: tool.name,
        idempotencyKey: key,
        args: parsed.data,
      });

      if (!claim.claimed) {
        if (claim.existing.status === 'succeeded') {
          const stored = claim.existing.result as ToolHandlerResult;
          return {
            ...base,
            ok: true,
            deduplicated: true,
            output: { ok: true, data: stored.data },
            citations: stored.citations ?? [],
            escalated: stored.escalated ?? false,
          };
        }
        return { ...base, ok: false, output: failure('IN_PROGRESS', 'This exact action is already being processed.') };
      }

      const { output, result } = await runHandler(tool, parsed.data, context);
      if (result) {
        await repo.complete(claim.id, result);
      } else {
        // Recorded as failed, so the next identical call may run it again.
        await repo.fail(claim.id, output);
      }
      return {
        ...base,
        ok: output.ok,
        output,
        citations: result?.citations ?? [],
        escalated: result?.escalated ?? false,
      };
    },
  };
}

export const toolsService = createToolsService(TOOLS);
