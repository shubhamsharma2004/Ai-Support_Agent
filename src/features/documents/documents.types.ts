import type { documents } from '../../shared/db/schema.js';

export type DocumentRow = typeof documents.$inferSelect;
export type DocumentStatus = DocumentRow['status'];

export const SUPPORTED_MIME_TYPES = ['application/pdf', 'text/plain'] as const;
export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

/** Public shape: the storage path and content hash stay internal. */
export interface DocumentDto {
  id: string;
  knowledgeBaseId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  errorMessage: string | null;
  chunkCount: number;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentChunkDto {
  id: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
}

export interface DocumentFile {
  filename: string;
  mimeType: string;
  data: Buffer;
}

export interface UploadedFile {
  originalName: string;
  buffer: Buffer;
}

/** What ingestion needs to know about a document it is about to process. */
export interface DocumentForIngestion {
  id: string;
  orgId: string;
  knowledgeBaseId: string;
  filename: string;
  mimeType: string;
  storagePath: string;
}

export interface ChunkToStore {
  chunkIndex: number;
  content: string;
  tokenCount: number;
  embedding: number[];
}
