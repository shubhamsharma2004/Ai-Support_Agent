import { UnrecoverableError, type Job } from 'bullmq';
import OpenAI from 'openai';
import type { Logger } from 'pino';
import { describeLlmError, isRetryableLlmError } from '../../shared/llm/errors.js';
import type { EmbeddingProvider } from '../../shared/llm/embeddings.js';
import type { IngestionJobData } from '../../shared/queue/ingestion-queue.js';
import type { documentsService } from '../documents/documents.service.js';
import { chunkText } from './ingestion.chunker.js';
import { extractText } from './ingestion.extractor.js';
import { PermanentIngestionError, type IngestionResult } from './ingestion.types.js';

export interface IngestionDeps {
  documents: Pick<
    typeof documentsService,
    'startProcessing' | 'readFile' | 'saveChunks' | 'markFailed'
  >;
  embedder: EmbeddingProvider;
  logger: Logger;
}

/** The parts of a BullMQ job the processor uses (kept small so tests can pass a plain object). */
export type IngestionJob = Pick<Job<IngestionJobData>, 'id' | 'data' | 'attemptsMade' | 'opts'>;

/**
 * Pipeline: extract text -> chunk -> embed -> store.
 *
 * Idempotent: the only write is saveChunks, which replaces all of the document's chunks
 * in one transaction. Running the same job twice (retry, reindex, duplicate delivery)
 * leaves exactly one set of chunks.
 */
export function createIngestionProcessor(deps: IngestionDeps) {
  return async function processIngestionJob(job: IngestionJob): Promise<IngestionResult> {
    const { orgId, documentId } = job.data;
    const log = deps.logger.child({ jobId: job.id, orgId, documentId, attempt: job.attemptsMade + 1 });

    const document = await deps.documents.startProcessing(orgId, documentId);
    if (!document) {
      log.info('document was deleted before processing, skipping');
      return { status: 'skipped', reason: 'document deleted' };
    }

    try {
      const buffer = await deps.documents.readFile(document.storagePath);
      const text = await extractText(buffer, document.mimeType);
      if (!text) {
        throw new PermanentIngestionError(
          'No text could be extracted (scanned PDFs need OCR, which is not supported)',
        );
      }

      const chunks = chunkText(text);
      const embeddings = await deps.embedder.embed(chunks.map((chunk) => chunk.content));
      const saved = await deps.documents.saveChunks(
        orgId,
        documentId,
        chunks.map((chunk, i) => ({ ...chunk, embedding: embeddings[i]! })),
      );
      if (!saved) {
        log.info('document was deleted during processing, discarding chunks');
        return { status: 'skipped', reason: 'document deleted' };
      }

      log.info({ chunkCount: chunks.length, filename: document.filename }, 'document ingested');
      return { status: 'ready', chunkCount: chunks.length };
    } catch (err) {
      const permanent = isPermanentFailure(err);
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      log.error({ err, permanent, lastAttempt }, 'document ingestion failed');

      // Status stays "processing" between retries; it becomes "failed" only when no retry is left.
      if (permanent || lastAttempt) {
        await deps.documents.markFailed(orgId, documentId, failureMessage(err));
      }
      // UnrecoverableError tells BullMQ to skip the remaining attempts.
      if (permanent) throw new UnrecoverableError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };
}

function isPermanentFailure(err: unknown): boolean {
  if (err instanceof PermanentIngestionError) return true;
  // A 400/401/404 from the embedding API (bad key, unknown model) won't fix itself on retry.
  return err instanceof OpenAI.APIError && !isRetryableLlmError(err);
}

/** Stored on the document and shown to the tenant, so it must not leak internals. */
function failureMessage(err: unknown): string {
  if (err instanceof PermanentIngestionError) return err.message;
  // APIConnectionError is a subclass of APIError, so this covers network failures too.
  if (err instanceof OpenAI.APIError) return `Embedding failed: ${describeLlmError(err)}`;
  return 'Unexpected error while processing the document';
}
