import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { isUniqueViolation } from '../../shared/db/errors.js';
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../shared/errors/index.js';
import { logger } from '../../shared/logger/logger.js';
import { enqueueIngestion, removeIngestionJob } from '../../shared/queue/ingestion-queue.js';
import { fileStorage } from '../../shared/storage/file-storage.js';
import { documentStorageKey } from '../../shared/storage/storage-keys.js';
import { sha256Hex } from '../../shared/utils/crypto.js';
import { knowledgeBasesService } from '../knowledge-bases/knowledge-bases.service.js';
import { detectFileType } from './documents.upload.js';
import { documentsRepository as repo } from './documents.repository.js';
import type {
  ChunkToStore,
  DocumentChunkDto,
  DocumentDto,
  DocumentFile,
  DocumentForIngestion,
  DocumentRow,
  DocumentStatus,
  UploadedFile,
} from './documents.types.js';

const MAX_FILENAME_LENGTH = 255;
const QUEUE_DOWN_MESSAGE =
  'Could not queue the document for processing. Retry with the reindex endpoint.';

function toDto(row: DocumentRow): DocumentDto {
  return {
    id: row.id,
    knowledgeBaseId: row.knowledgeBaseId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    errorMessage: row.errorMessage,
    chunkCount: row.chunkCount,
    processedAt: row.processedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const notFound = () => new NotFoundError('Document not found');

/** Scoped to the knowledge base in the URL, so /kb-A/documents/<doc-of-kb-B> is a 404. */
async function getOwnedDocument(orgId: string, kbId: string, documentId: string) {
  const row = await repo.findById(orgId, documentId);
  if (!row || row.knowledgeBaseId !== kbId) throw notFound();
  return row;
}

/**
 * If Redis is down the document can't be processed. Marking it failed (instead of leaving
 * it "pending" forever) tells the client exactly what happened and how to recover.
 */
async function queueForIngestion(orgId: string, documentId: string): Promise<void> {
  try {
    await enqueueIngestion({ orgId, documentId });
  } catch (err) {
    logger.error({ err, orgId, documentId }, 'failed to enqueue ingestion job');
    await repo.setStatus(orgId, documentId, 'failed', QUEUE_DOWN_MESSAGE);
    throw new ServiceUnavailableError('Document processing queue is unavailable, please retry later');
  }
}

export const documentsService = {
  // --- HTTP API ---

  /** Stores the file, records it as "pending" and queues it. Processing happens in the worker. */
  async upload(orgId: string, kbId: string, file: UploadedFile): Promise<DocumentDto> {
    await knowledgeBasesService.get(orgId, kbId); // 404 unless the KB belongs to this org

    const mimeType = detectFileType(file.originalName, file.buffer);
    const contentHash = sha256Hex(file.buffer);
    const documentId = randomUUID();
    const storagePath = documentStorageKey(orgId, kbId, documentId, mimeType);

    let row: DocumentRow;
    try {
      row = await repo.insert({
        id: documentId,
        orgId,
        knowledgeBaseId: kbId,
        filename: path.basename(file.originalName).slice(0, MAX_FILENAME_LENGTH),
        mimeType,
        sizeBytes: file.buffer.length,
        storagePath,
        contentHash,
      });
    } catch (err) {
      if (isUniqueViolation(err, 'documents_kb_content_hash_unique')) {
        const existing = await repo.findByContentHash(orgId, kbId, contentHash);
        throw new ConflictError('This file is already in this knowledge base', {
          existingDocumentId: existing?.id,
        });
      }
      throw err;
    }

    try {
      await fileStorage.save(storagePath, file.buffer);
    } catch (err) {
      // No file means nothing to process: remove the row so a retry can upload again.
      await repo.delete(orgId, documentId);
      throw err;
    }

    await queueForIngestion(orgId, documentId);
    return toDto(row);
  },

  async list(orgId: string, kbId: string, status?: DocumentStatus): Promise<DocumentDto[]> {
    await knowledgeBasesService.get(orgId, kbId);
    const rows = await repo.list(orgId, kbId, status);
    return rows.map(toDto);
  },

  async get(orgId: string, kbId: string, documentId: string): Promise<DocumentDto> {
    return toDto(await getOwnedDocument(orgId, kbId, documentId));
  },

  /** The extracted text as the agent sees it: the stored chunks, in order. */
  async listChunks(orgId: string, kbId: string, documentId: string): Promise<DocumentChunkDto[]> {
    await getOwnedDocument(orgId, kbId, documentId);
    return repo.listChunks(orgId, documentId);
  },

  /** The originally uploaded file. */
  async getFile(orgId: string, kbId: string, documentId: string): Promise<DocumentFile> {
    const row = await getOwnedDocument(orgId, kbId, documentId);
    try {
      return { filename: row.filename, mimeType: row.mimeType, data: await fileStorage.read(row.storagePath) };
    } catch {
      // The row (and its chunks) can outlive the file, e.g. on hosting with a temporary disk.
      throw new NotFoundError('The original file is no longer stored; upload it again to view it');
    }
  },

  async delete(orgId: string, kbId: string, documentId: string): Promise<void> {
    await getOwnedDocument(orgId, kbId, documentId);
    const deleted = await repo.delete(orgId, documentId);
    if (!deleted) throw notFound();
    // The row (and its chunks) is the source of truth and is already gone. The file and a
    // queued job are cleaned up best-effort; leftovers are harmless.
    await Promise.all([
      fileStorage.delete(deleted.storagePath).catch((err: unknown) => {
        logger.warn({ err, documentId }, 'could not delete document file');
      }),
      removeIngestionJob(documentId),
    ]);
  },

  /** Re-runs ingestion, e.g. after a failure or after changing the embedding model. */
  async reindex(orgId: string, kbId: string, documentId: string): Promise<DocumentDto> {
    await getOwnedDocument(orgId, kbId, documentId);
    const row = await repo.setStatus(orgId, documentId, 'pending');
    if (!row) throw notFound();
    await queueForIngestion(orgId, documentId);
    return toDto(row);
  },

  // --- Used by the ingestion worker ---

  /** Marks the document "processing". Returns null if it was deleted after being queued. */
  async startProcessing(orgId: string, documentId: string): Promise<DocumentForIngestion | null> {
    const row = await repo.setStatus(orgId, documentId, 'processing');
    if (!row) return null;
    return {
      id: row.id,
      orgId: row.orgId,
      knowledgeBaseId: row.knowledgeBaseId,
      filename: row.filename,
      mimeType: row.mimeType,
      storagePath: row.storagePath,
    };
  },

  async readFile(storagePath: string): Promise<Buffer> {
    return fileStorage.read(storagePath);
  },

  /** Atomically replaces all chunks and marks the document ready. False if it was deleted meanwhile. */
  async saveChunks(orgId: string, documentId: string, chunks: ChunkToStore[]): Promise<boolean> {
    return repo.replaceChunks(orgId, documentId, chunks);
  },

  async markFailed(orgId: string, documentId: string, errorMessage: string): Promise<void> {
    await repo.setStatus(orgId, documentId, 'failed', errorMessage);
  },
};
