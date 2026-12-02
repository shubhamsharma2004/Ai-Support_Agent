import { z } from 'zod';
import { documentStatus } from '../../shared/db/schema.js';

export const knowledgeBaseParams = z.object({
  kbId: z.uuid(),
});

export const documentParams = z.object({
  kbId: z.uuid(),
  documentId: z.uuid(),
});

export const listDocumentsQuery = z.object({
  status: z.enum(documentStatus.enumValues).optional(),
});

export type DocumentParams = z.infer<typeof documentParams>;
export type ListDocumentsQuery = z.infer<typeof listDocumentsQuery>;
