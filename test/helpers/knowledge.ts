import { randomUUID } from 'node:crypto';
import { documentChunks, documents } from '../../src/shared/db/schema.js';
import { estimateTokens } from '../../src/features/ingestion/ingestion.chunker.js';
import { embedText } from './fake-embedder.js';
import type { TestDb } from './test-db.js';

/**
 * Inserts a "ready" document with one chunk per given text, embedded with the fake
 * embedder. Faster than upload + worker when a test only needs searchable content.
 */
export async function insertDocumentWithChunks(
  db: TestDb,
  params: { orgId: string; knowledgeBaseId: string; filename: string; chunks: string[] },
) {
  const [doc] = await db
    .insert(documents)
    .values({
      orgId: params.orgId,
      knowledgeBaseId: params.knowledgeBaseId,
      filename: params.filename,
      mimeType: 'text/plain',
      sizeBytes: params.chunks.join('\n').length,
      storagePath: `${params.orgId}/${params.knowledgeBaseId}/${randomUUID()}.txt`,
      contentHash: randomUUID(),
      status: 'ready',
      chunkCount: params.chunks.length,
      processedAt: new Date(),
    })
    .returning();
  const chunkRows = await db
    .insert(documentChunks)
    .values(
      params.chunks.map((content, chunkIndex) => ({
        orgId: params.orgId,
        knowledgeBaseId: params.knowledgeBaseId,
        documentId: doc!.id,
        chunkIndex,
        content,
        tokenCount: estimateTokens(content),
        embedding: embedText(content),
      })),
    )
    .returning({ id: documentChunks.id });
  return { document: doc!, chunkIds: chunkRows.map((c) => c.id) };
}
