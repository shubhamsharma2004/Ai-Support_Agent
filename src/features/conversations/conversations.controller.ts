import type { Request, Response } from 'express';
import { requireTenant, toAppError } from '../../shared/middleware/index.js';
import type {
  CreateConversationInput,
  SendMessageInput,
  UpdateConversationInput,
} from './conversations.schema.js';
import { conversationsService } from './conversations.service.js';

type Params = { conversationId: string };

export const conversationsController = {
  async create(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.status(201).json(await conversationsService.create(orgId, req.body as CreateConversationInput));
  },

  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { customerId } = req.query as { customerId?: string };
    res.json({ items: await conversationsService.list(orgId, customerId) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    res.json(await conversationsService.get(orgId, conversationId));
  },

  async update(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    const { status } = req.body as UpdateConversationInput;
    res.json(await conversationsService.updateStatus(orgId, conversationId, status));
  },

  async delete(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    await conversationsService.delete(orgId, conversationId);
    res.status(204).end();
  },

  async sendMessage(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    const { message, knowledgeBaseIds } = req.body as SendMessageInput;
    res.json(await conversationsService.sendMessage(orgId, conversationId, message, knowledgeBaseIds));
  },

  /**
   * Same chat turn as sendMessage, delivered as Server-Sent Events: `tool_call` and
   * `tool_result` while tools run, `delta` text pieces as the answer is generated, then
   * `done` with the same body as the non-streaming endpoint (or `error`).
   */
  async streamMessage(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    const { message, knowledgeBaseIds } = req.body as SendMessageInput;

    // Fail with a normal JSON error (404/409) while we still can, before the stream opens.
    await conversationsService.assertCanChat(orgId, conversationId);

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Stops reverse proxies such as nginx from buffering the stream.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const reply = await conversationsService.sendMessage(
        orgId,
        conversationId,
        message,
        knowledgeBaseIds,
        ({ type, ...data }) => send(type, data),
      );
      send('done', reply);
    } catch (err) {
      const error = toAppError(err);
      if (error.statusCode >= 500) req.log.error({ err }, 'streaming chat turn failed');
      send('error', { code: error.code, message: error.message });
    } finally {
      res.end();
    }
  },
};
