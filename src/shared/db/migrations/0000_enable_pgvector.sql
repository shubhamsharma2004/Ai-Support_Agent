-- pgvector provides the vector column type and the HNSW index used for semantic search.
-- It must exist before any table that uses it, so it runs as the first migration.
CREATE EXTENSION IF NOT EXISTS vector;
