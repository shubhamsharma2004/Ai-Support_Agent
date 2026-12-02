import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type {
  CreateKnowledgeBaseInput,
  UpdateKnowledgeBaseInput,
} from './knowledge-bases.schema.js';
import { knowledgeBasesService } from './knowledge-bases.service.js';

type KbParams = { kbId: string };

export const knowledgeBasesController = {
  async create(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const created = await knowledgeBasesService.create(orgId, req.body as CreateKnowledgeBaseInput);
    res.status(201).json(created);
  },

  async list(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json({ items: await knowledgeBasesService.list(orgId) });
  },

  async get(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId } = req.params as KbParams;
    res.json(await knowledgeBasesService.get(orgId, kbId));
  },

  async update(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId } = req.params as KbParams;
    res.json(
      await knowledgeBasesService.update(orgId, kbId, req.body as UpdateKnowledgeBaseInput),
    );
  },

  async delete(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { kbId } = req.params as KbParams;
    await knowledgeBasesService.delete(orgId, kbId);
    res.status(204).end();
  },
};
