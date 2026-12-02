# Database Schema and Migrations

PostgreSQL 16+ with the **pgvector** extension. The schema is defined in TypeScript with
Drizzle ORM in [`src/shared/db/tables/`](../src/shared/db/tables) and turned into SQL
migrations in [`src/shared/db/migrations/`](../src/shared/db/migrations).

## pgvector setup

1. **Extension.** The first migration enables it, before any table uses the vector type:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ```
2. **Vector column.** `document_chunks.embedding` is `vector(768)`: one 768-dimension
   embedding per chunk (Gemini `gemini-embedding-001` at 768 dimensions, or Ollama
   `nomic-embed-text`). `EMBEDDING_DIM` in `.env` must match it; the worker refuses to start
   otherwise.
3. **Index.** An HNSW index with cosine distance serves the semantic search:
   ```sql
   CREATE INDEX document_chunks_embedding_hnsw_idx
     ON document_chunks USING hnsw (embedding vector_cosine_ops);
   ```
4. **Query.** Retrieval orders by cosine distance (`<=>`), and always filters by `org_id`
   (and optionally `knowledge_base_id`) in the same SQL statement:
   ```sql
   SELECT id, content, 1 - (embedding <=> $1) AS score
   FROM document_chunks
   WHERE org_id = $2 AND 1 - (embedding <=> $1) >= $3
   ORDER BY embedding <=> $1
   LIMIT $4;
   ```

## Relationships

```mermaid
erDiagram
    organizations ||--o{ prompt_versions : "has versions"
    organizations ||--o{ knowledge_bases : owns
    knowledge_bases ||--o{ documents : contains
    documents ||--o{ document_chunks : "split into"
    organizations ||--o{ customers : has
    customers ||--o{ orders : places
    customers ||--o{ conversations : has
    conversations ||--o{ messages : contains
    conversations ||--o{ conversation_summaries : "summarized by"
    conversations ||--o{ tool_executions : "idempotency log"
    conversations |o--o{ tickets : creates
    customers |o--o{ tickets : about
```

Every tenant-owned table has an `org_id` foreign key to `organizations` with
`ON DELETE CASCADE`: deleting an organization removes all of its data.

## Tables

### Tenants and prompts

| Table | Key columns | Constraints |
| --- | --- | --- |
| `organizations` | `id`, `name`, `slug`, `api_key_hash`, `api_key_prefix`, timestamps | `slug` unique; `api_key_hash` unique (only a SHA-256 hash of the API key is stored) |
| `prompt_versions` | `org_id`, `version`, `content`, `is_active` | unique (`org_id`, `version`); **partial unique index** on `org_id` `WHERE is_active`, so at most one active prompt per organization |

### Knowledge base

| Table | Key columns | Constraints |
| --- | --- | --- |
| `knowledge_bases` | `org_id`, `name`, `description` | unique (`org_id`, `name`) |
| `documents` | `org_id`, `knowledge_base_id`, `filename`, `mime_type`, `size_bytes`, `storage_path`, `content_hash`, `status` (`pending` / `processing` / `ready` / `failed`), `error_message`, `chunk_count`, `processed_at` | unique (`knowledge_base_id`, `content_hash`) rejects the same file twice; **composite FK** (`knowledge_base_id`, `org_id`) → `knowledge_bases` (`id`, `org_id`) |
| `document_chunks` | `org_id`, `knowledge_base_id`, `document_id`, `chunk_index`, `content`, `token_count`, `embedding vector(768)` | unique (`document_id`, `chunk_index`); **composite FK** (`document_id`, `org_id`, `knowledge_base_id`) → `documents`; btree index (`org_id`, `knowledge_base_id`); HNSW index on `embedding` |

The composite foreign keys make the database itself reject a document or chunk whose
organization differs from its parent's, as a second line of defence for tenant isolation.

### Customers and orders (mock shop data)

| Table | Key columns | Constraints |
| --- | --- | --- |
| `customers` | `org_id`, `name`, `email`, `phone` | unique (`org_id`, `email`) |
| `orders` | `org_id`, `customer_id`, `order_number`, `status` (`pending` … `refunded`), `total_cents`, `currency`, `items` (jsonb), `carrier`, `tracking_number`, `estimated_delivery`, `placed_at` | unique (`org_id`, `order_number`); money stored as integer minor units (cents/paise) |

### Conversations, tickets and tools

| Table | Key columns | Constraints |
| --- | --- | --- |
| `conversations` | `org_id`, `customer_id`, `title`, `status` (`open` / `escalated` / `closed`) | index (`org_id`, `customer_id`) |
| `messages` | `seq` (identity, insertion order), `org_id`, `conversation_id`, `role` (`user` / `assistant` / `tool`), `content`, `tool_calls` (jsonb), `tool_call_id`, `tool_name`, `citations` (jsonb), `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_version` | index (`conversation_id`, `seq`) |
| `conversation_summaries` | `org_id`, `conversation_id`, `summary`, `last_message_id`, `message_count` | rolling summary used as conversation memory |
| `tickets` | `org_id`, `conversation_id`, `customer_id`, `kind` (`support` / `escalation`), `subject`, `description`, `priority`, `status` | `conversation_id` / `customer_id` set to null on delete, so tickets outlive the chat |
| `tool_executions` | `org_id`, `conversation_id`, `tool_name`, `idempotency_key`, `args`, `result`, `status` (`pending` / `succeeded` / `failed`) | unique (`org_id`, `idempotency_key`): a side-effecting tool call (ticket, escalation) runs only once |

## Migration files

| File | What it does |
| --- | --- |
| `0000_enable_pgvector.sql` | Enables the `vector` extension |
| `0001_initial_schema.sql` | Creates the enums, all tables, foreign keys and indexes (including HNSW) |
| `0002_agent_support_columns.sql` | Adds `messages.seq` and `messages.prompt_version`, the `pending` tool execution status and `tool_executions.updated_at` |

## Running migrations

```bash
npm run db:migrate      # development: applies pending migrations with drizzle-kit
npm run start:prod      # production: applies pending migrations, then starts the API
npm run db:generate     # after changing src/shared/db/tables/*: creates a new migration file
```

Applied migrations are recorded in the database, so running them again is safe: only new
ones are applied.
