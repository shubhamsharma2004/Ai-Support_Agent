export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentName: string;
  knowledgeBaseId: string;
  content: string;
  /** Cosine similarity, 0..1 in practice; higher means more relevant. */
  score: number;
}

export interface SearchOptions {
  /** Limit to these knowledge bases (still within the caller's org). Default: all of the org's. */
  knowledgeBaseIds?: string[] | undefined;
  topK?: number | undefined;
  minScore?: number | undefined;
}

export interface RetrievalResult {
  /** False when nothing passed the similarity threshold. */
  found: boolean;
  chunks: RetrievedChunk[];
}
