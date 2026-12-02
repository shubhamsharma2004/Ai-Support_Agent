import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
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

  async sendMessage(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { conversationId } = req.params as Params;
    const { message, knowledgeBaseIds } = req.body as SendMessageInput;
    res.json(await conversationsService.sendMessage(orgId, conversationId, message, knowledgeBaseIds));
  },
};
