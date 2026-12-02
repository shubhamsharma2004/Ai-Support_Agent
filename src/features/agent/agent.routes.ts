import { Router } from 'express';
import { agentController as controller } from './agent.controller.js';

/** Mounted under /api/v1/agent behind the tenant API key. */
export const agentRouter = Router();

agentRouter.get('/system-prompt', controller.systemPromptPreview);
