import type { Request, Response } from 'express';
import { TOOLS } from './tools.registry.js';
import { toolsService } from './tools.service.js';

export const toolsController = {
  /** The exact tool definitions the LLM receives, for documentation and debugging. */
  list(_req: Request, res: Response) {
    const idempotent = new Map(TOOLS.map((tool) => [tool.name, tool.idempotent]));
    res.json({
      items: toolsService.specs().map((spec) => ({
        name: spec.function.name,
        description: spec.function.description,
        parameters: spec.function.parameters ?? null,
        idempotent: idempotent.get(spec.function.name) ?? false,
      })),
    });
  },
};
