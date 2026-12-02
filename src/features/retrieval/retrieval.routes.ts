import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { retrievalController as controller } from './retrieval.controller.js';
import { searchBody } from './retrieval.schema.js';

/** Mounted under /api/v1/retrieval behind the tenant API key. */
export const retrievalRouter = Router();

retrievalRouter.post('/search', validate({ body: searchBody }), controller.search);
