import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import type { SearchInput } from './retrieval.schema.js';
import { retrievalService } from './retrieval.service.js';

export const retrievalController = {
  /** Direct access to search, for testing retrieval quality without going through the LLM. */
  async search(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const { query, ...options } = req.body as SearchInput;
    res.json(await retrievalService.search(orgId, query, options));
  },
};
