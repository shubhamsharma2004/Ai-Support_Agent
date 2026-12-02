import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { CreateOrganizationInput, UpdateSystemPromptInput } from './organizations.schema.js';
import { organizationsService } from './organizations.service.js';

export const organizationsController = {
  // --- Admin (platform operator) ---

  async create(req: Request, res: Response) {
    const created = await organizationsService.create(req.body as CreateOrganizationInput);
    res.status(201).json(created);
  },

  async list(_req: Request, res: Response) {
    res.json({ items: await organizationsService.list() });
  },

  // --- Tenant (acts on the org that owns the API key) ---

  async getCurrent(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json(await organizationsService.getById(orgId));
  },

  async getSystemPrompt(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json(await organizationsService.getActivePrompt(orgId));
  },

  async listSystemPromptVersions(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    res.json({ items: await organizationsService.listPromptVersions(orgId) });
  },

  async updateSystemPrompt(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { content } = req.body as UpdateSystemPromptInput;
    res.status(201).json(await organizationsService.updateSystemPrompt(orgId, content));
  },

  async activateSystemPromptVersion(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { version } = req.params as unknown as { version: number };
    res.json(await organizationsService.activatePromptVersion(orgId, version));
  },
};
