import { and, cosineDistance, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { documentChunks, documents } from '../../shared/db/schema.js';
import type { RetrievedChunk } from './retrieval.types.js';

// Read-only access to chunks written by the documents feature (via ingestion).

export const retrievalRepository = {
  /**
   * Nearest chunks to the query vector by cosine distance (pgvector `<=>`, served by the
   * HNSW index). The org filter is part of the SQL itself, never applied afterwards, so
   * another tenant's chunks can't appear in the results at all.
   */
  async searchChunks(params: {
    orgId: string;
    embedding: number[];
    knowledgeBaseIds?: string[] | undefined;
    limit: number;
    minScore: number;
  }): Promise<RetrievedChunk[]> {
    const distance = cosineDistance(documentChunks.embedding, params.embedding);
    // Cosine similarity = 1 - cosine distance.
    const score = sql<number>`1 - (${distance})`;

    const rows = await db
      .select({
        chunkId: documentChunks.id,
        documentId: documentChunks.documentId,
        documentName: documents.filename,
        knowledgeBaseId: documentChunks.knowledgeBaseId,
        content: documentChunks.content,
        score,
      })
      .from(documentChunks)
      .innerJoin(
        documents,
        and(eq(documents.id, documentChunks.documentId), eq(documents.orgId, params.orgId)),
      )
      .where(
        and(
          eq(documentChunks.orgId, params.orgId),
          params.knowledgeBaseIds
            ? inArray(documentChunks.knowledgeBaseId, params.knowledgeBaseIds)
            : undefined,
          sql`${score} >= ${params.minScore}`,
        ),
      )
      .orderBy(distance)
      .limit(params.limit);

    return rows.map((row) => ({ ...row, score: Number(row.score) }));
  },
};
