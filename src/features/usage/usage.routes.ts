import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { usageController as controller } from './usage.controller.js';
import { usageQuery } from './usage.schema.js';

/** Mounted under /api/v1/usage behind the tenant API key. */
export const usageRouter = Router();

usageRouter.get('/', validate({ query: usageQuery }), controller.report);
