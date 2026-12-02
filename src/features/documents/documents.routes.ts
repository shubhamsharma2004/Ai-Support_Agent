import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { documentsController as controller } from './documents.controller.js';
import { documentParams, knowledgeBaseParams, listDocumentsQuery } from './documents.schema.js';
import { parseSingleUpload } from './documents.upload.js';

/**
 * Mounted under /api/v1/knowledge-bases/:kbId/documents behind the tenant API key.
 * mergeParams lets these handlers see :kbId from the mount path.
 */
export const documentsRouter = Router({ mergeParams: true });

documentsRouter.post(
  '/',
  validate({ params: knowledgeBaseParams }),
  parseSingleUpload,
  controller.upload,
);
documentsRouter.get(
  '/',
  validate({ params: knowledgeBaseParams, query: listDocumentsQuery }),
  controller.list,
);
documentsRouter.get('/:documentId', validate({ params: documentParams }), controller.get);
documentsRouter.get('/:documentId/chunks', validate({ params: documentParams }), controller.listChunks);
documentsRouter.get('/:documentId/file', validate({ params: documentParams }), controller.getFile);
documentsRouter.delete('/:documentId', validate({ params: documentParams }), controller.delete);
documentsRouter.post(
  '/:documentId/reindex',
  validate({ params: documentParams }),
  controller.reindex,
);
