import type { knowledgeBases } from '../../shared/db/schema.js';

export type KnowledgeBaseRow = typeof knowledgeBases.$inferSelect;

export interface KnowledgeBaseDto {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}
