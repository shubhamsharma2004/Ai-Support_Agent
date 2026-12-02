import {
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './common.js';
import { orgIdColumn } from './organizations.js';

/**
 * Size of the embedding vectors stored in document_chunks. A pgvector column has a fixed
 * dimension, so this must equal EMBEDDING_DIM; changing it needs a migration and re-embedding.
 */
export const EMBEDDING_DIMENSIONS = 768;

export const knowledgeBases = pgTable(
  'knowledge_bases',
  {
    id: id(),
    orgId: orgIdColumn(),
    name: text('name').notNull(),
    description: text('description'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('knowledge_bases_org_name_unique').on(t.orgId, t.name),
    // Target for the composite foreign key below.
    unique('knowledge_bases_id_org_unique').on(t.id, t.orgId),
  ],
);

export const documentStatus = pgEnum('document_status', ['pending', 'processing', 'ready', 'failed']);

export const documents = pgTable(
  'documents',
  {
    id: id(),
    orgId: orgIdColumn(),
    knowledgeBaseId: uuid('knowledge_base_id').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storagePath: text('storage_path').notNull(),
    // SHA-256 of the file bytes: lets us reject the same file uploaded twice into one KB.
    contentHash: text('content_hash').notNull(),
    status: documentStatus('status').notNull().default('pending'),
    errorMessage: text('error_message'),
    chunkCount: integer('chunk_count').notNull().default(0),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('documents_kb_content_hash_unique').on(t.knowledgeBaseId, t.contentHash),
    unique('documents_id_org_kb_unique').on(t.id, t.orgId, t.knowledgeBaseId),
    // Composite FK: the database refuses a document whose org differs from its knowledge
    // base's org, so even an application bug can't attach org A's file to org B's KB.
    foreignKey({
      name: 'documents_kb_same_org_fk',
      columns: [t.knowledgeBaseId, t.orgId],
      foreignColumns: [knowledgeBases.id, knowledgeBases.orgId],
    }).onDelete('cascade'),
  ],
);

export const documentChunks = pgTable(
  'document_chunks',
  {
    id: id(),
    // org_id and knowledge_base_id are copied from the document so vector search can
    // filter on them directly, without a join.
    orgId: orgIdColumn(),
    knowledgeBaseId: uuid('knowledge_base_id').notNull(),
    documentId: uuid('document_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    tokenCount: integer('token_count').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('document_chunks_document_index_unique').on(t.documentId, t.chunkIndex),
    // Keeps the copied org_id / knowledge_base_id consistent with the parent document.
    foreignKey({
      name: 'document_chunks_document_same_tenant_fk',
      columns: [t.documentId, t.orgId, t.knowledgeBaseId],
      foreignColumns: [documents.id, documents.orgId, documents.knowledgeBaseId],
    }).onDelete('cascade'),
    index('document_chunks_org_kb_idx').on(t.orgId, t.knowledgeBaseId),
    // HNSW = approximate nearest-neighbour index; cosine ops match our cosine similarity search.
    index('document_chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);
