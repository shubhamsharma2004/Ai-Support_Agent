import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { documentChunks, documents } from '../../shared/db/schema.js';
import type { ChunkToStore, DocumentRow, DocumentStatus } from './documents.types.js';

// Rows per INSERT: keeps each statement well under Postgres's 65,535 parameter limit.
const CHUNK_INSERT_BATCH = 500;

const scoped = (orgId: string, documentId: string) =>
  and(eq(documents.orgId, orgId), eq(documents.id, documentId));

export const documentsRepository = {
  async insert(values: typeof documents.$inferInsert): Promise<DocumentRow> {
    const [row] = await db.insert(documents).values(values).returning();
    if (!row) throw new Error('insert into documents returned no row');
    return row;
  },

  async list(orgId: string, kbId: string, status?: DocumentStatus): Promise<DocumentRow[]> {
    return db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.knowledgeBaseId, kbId),
          status ? eq(documents.status, status) : undefined,
        ),
      )
      .orderBy(asc(documents.createdAt));
  },

  async findById(orgId: string, documentId: string): Promise<DocumentRow | undefined> {
    const [row] = await db.select().from(documents).where(scoped(orgId, documentId));
    return row;
  },

  async findByContentHash(
    orgId: string,
    kbId: string,
    contentHash: string,
  ): Promise<DocumentRow | undefined> {
    const [row] = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.knowledgeBaseId, kbId),
          eq(documents.contentHash, contentHash),
        ),
      );
    return row;
  },

  /** The document's chunks in reading order (without the embedding vectors, which are large). */
  async listChunks(orgId: string, documentId: string) {
    return db
      .select({
        id: documentChunks.id,
        chunkIndex: documentChunks.chunkIndex,
        content: documentChunks.content,
        tokenCount: documentChunks.tokenCount,
      })
      .from(documentChunks)
      .where(and(eq(documentChunks.orgId, orgId), eq(documentChunks.documentId, documentId)))
      .orderBy(asc(documentChunks.chunkIndex));
  },

  /** Deletes the document; its chunks go with it (ON DELETE CASCADE). */
  async delete(orgId: string, documentId: string): Promise<DocumentRow | undefined> {
    const [row] = await db.delete(documents).where(scoped(orgId, documentId)).returning();
    return row;
  },

  async setStatus(
    orgId: string,
    documentId: string,
    status: DocumentStatus,
    errorMessage: string | null = null,
  ): Promise<DocumentRow | undefined> {
    const [row] = await db
      .update(documents)
      .set({ status, errorMessage })
      .where(scoped(orgId, documentId))
      .returning();
    return row;
  },

  /**
   * Swaps the document's chunks in ONE transaction: delete the old ones, insert the new
   * ones, mark the document ready. A retried or repeated job therefore replaces chunks
   * instead of adding duplicates, and readers never see a half-written document.
   * Returns false if the document was deleted while it was being processed.
   */
  async replaceChunks(orgId: string, documentId: string, chunks: ChunkToStore[]): Promise<boolean> {
    return db.transaction(async (tx) => {
      // The row lock makes a concurrent delete wait for us, or makes us see that it already happened.
      const [doc] = await tx
        .select({ knowledgeBaseId: documents.knowledgeBaseId })
        .from(documents)
        .where(scoped(orgId, documentId))
        .for('update');
      if (!doc) return false;

      await tx.delete(documentChunks).where(eq(documentChunks.documentId, documentId));

      for (let start = 0; start < chunks.length; start += CHUNK_INSERT_BATCH) {
        await tx.insert(documentChunks).values(
          chunks.slice(start, start + CHUNK_INSERT_BATCH).map((chunk) => ({
            orgId,
            knowledgeBaseId: doc.knowledgeBaseId,
            documentId,
            ...chunk,
          })),
        );
      }

      await tx
        .update(documents)
        .set({
          status: 'ready',
          errorMessage: null,
          chunkCount: chunks.length,
          processedAt: new Date(),
        })
        .where(scoped(orgId, documentId));
      return true;
    });
  },
};
