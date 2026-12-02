import { Router } from 'express';
import { toolsController as controller } from './tools.controller.js';

/** Mounted under /api/v1/tools behind the tenant API key. */
export const toolsRouter = Router();

toolsRouter.get('/', controller.list);
