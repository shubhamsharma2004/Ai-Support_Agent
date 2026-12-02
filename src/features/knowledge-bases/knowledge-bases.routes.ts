import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { knowledgeBasesController as controller } from './knowledge-bases.controller.js';
import {
  createKnowledgeBaseBody,
  knowledgeBaseParams,
  updateKnowledgeBaseBody,
} from './knowledge-bases.schema.js';

/** Mounted under /api/v1/knowledge-bases behind the tenant API key. */
export const knowledgeBasesRouter = Router();

knowledgeBasesRouter.post('/', validate({ body: createKnowledgeBaseBody }), controller.create);
knowledgeBasesRouter.get('/', controller.list);
knowledgeBasesRouter.get('/:kbId', validate({ params: knowledgeBaseParams }), controller.get);
knowledgeBasesRouter.patch(
  '/:kbId',
  validate({ params: knowledgeBaseParams, body: updateKnowledgeBaseBody }),
  controller.update,
);
knowledgeBasesRouter.delete('/:kbId', validate({ params: knowledgeBaseParams }), controller.delete);
