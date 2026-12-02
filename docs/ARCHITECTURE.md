# Architecture

A multi-tenant customer support agent. Each organization (tenant) uploads its own documents;
its customers chat with an LLM agent that answers from those documents (RAG), looks up
orders, opens tickets and escalates to humans, all through function calling.

## Processes and infrastructure

```mermaid
flowchart LR
    client[Client / chat widget] -->|HTTPS + x-api-key| api[API process<br/>Express]
    api -->|SQL + pgvector| pg[(PostgreSQL 16<br/>+ pgvector)]
    api -->|rate limits, embedding cache| redis[(Redis 7)]
    api -->|enqueue job| redis
    worker[Worker process<br/>BullMQ] -->|take job| redis
    worker --> pg
    api --> files[(Uploaded files<br/>local disk)]
    worker --> files
    api -->|chat + embeddings| llm[Gemini<br/>OpenAI-compatible API]
    api -.->|fallback| groq[Groq]
    worker -->|embeddings| llm
```

- The **API** handles HTTP. Slow work (PDF parsing, embedding whole documents) never runs
  in a request; it goes through the queue to the **worker**, which can be scaled separately.
- **Postgres** stores everything, including vectors (pgvector), so retrieval, tenant filters
  and transactions all live in one database.
- **Redis** holds the job queue, rate-limit counters and cached query embeddings.

## Code structure: feature-based

```
src/
  app.ts, server.ts, worker.ts, config/env.ts
  shared/      db, llm, queue, storage, middleware, errors, logger, redis, utils
  features/
    organizations/  knowledge-bases/  documents/  ingestion/  retrieval/
    customers/  tickets/  tools/  agent/  conversations/  usage/  health/
  docs/        OpenAPI catalog + Swagger route
```

Each feature folder owns its `routes -> controller -> service -> repository` chain, its Zod
schemas, types and tests. Features call each other **only through services**:

```mermaid
flowchart TD
    conversations --> agent
    conversations --> organizations
    conversations --> customers
    agent --> tools
    tools --> retrieval
    tools --> customers
    tools --> tickets
    documents --> knowledge-bases
    ingestion --> documents
    retrieval -.reads chunks.-> db[(shared/db)]
```

Why: a change to one capability stays in one folder, the "always filter by `org_id`" rule
lives in one repository per table, and the dependency graph has no cycles (e.g. the agent
reports `escalated: true` and *conversations* updates the status, instead of tools importing
conversations). `shared/` never imports a feature: where shared code needs feature logic (the
tenant middleware needs to look up API keys), `app.ts` passes it in.

## Request flow: one chat message

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant MW as Middleware
    participant CS as conversations
    participant A as agent
    participant L as LLM client
    participant T as tools
    participant R as retrieval
    participant DB as Postgres

    C->>MW: POST /conversations/:id/messages (x-api-key)
    MW->>DB: API key hash -> org (tenant)
    MW->>MW: validate body, rate limits (Redis)
    MW->>CS: sendMessage(orgId, id, message)
    CS->>DB: conversation, org prompt, customer, summary + recent messages
    CS->>A: run(system prompt, memory, message)
    loop at most 5 LLM calls
        A->>L: complete(messages, tools)
        L-->>A: tool_calls (e.g. search_knowledge_base)
        A->>T: execute(call, {orgId, customerId, conversationId})
        T->>T: validate args (Zod), idempotency claim if side effect
        T->>R: search(orgId, query)
        R->>DB: cosine search WHERE org_id = ... (HNSW)
        R-->>T: chunks above threshold
        T-->>A: { ok, data } as a tool message
    end
    L-->>A: final text answer
    A-->>CS: reply, citations, toolsUsed, usage, steps
    CS->>DB: store the whole turn (one transaction)
    CS-->>C: { reply, citations, toolsUsed, usage, escalated }
```

## Request flow: document ingestion

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant API as documents (API)
    participant FS as File storage
    participant Q as Redis / BullMQ
    participant W as Worker (ingestion)
    participant E as Embeddings API
    participant DB as Postgres

    C->>API: POST /knowledge-bases/:kbId/documents (file)
    API->>API: check type from bytes, size, SHA-256
    API->>DB: insert document (pending), unique (kb, hash)
    API->>FS: save <org>/<kb>/<doc>.pdf
    API->>Q: add job, jobId = documentId
    API-->>C: 202 { status: pending }
    Q->>W: job { orgId, documentId }
    W->>DB: status = processing
    W->>FS: read file
    W->>W: extract text, clean up, sentence-aware chunks (~800 tokens, 100 overlap)
    W->>E: embed chunks in batches (retry with backoff)
    W->>DB: BEGIN; lock document; delete old chunks; insert new; status = ready; COMMIT
    Note over W,DB: on failure: retry (3 attempts, exponential backoff),<br/>then status = failed + error_message
```

## Database schema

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
    conversations ||--o{ tickets : creates
    customers ||--o{ tickets : about

    organizations {
        uuid id PK
        text name
        text slug UK
        text api_key_hash UK
        text api_key_prefix
    }
    prompt_versions {
        uuid id PK
        uuid org_id FK
        int version
        text content
        bool is_active "one active per org (partial unique index)"
    }
    knowledge_bases {
        uuid id PK
        uuid org_id FK
        text name "unique per org"
    }
    documents {
        uuid id PK
        uuid org_id FK
        uuid knowledge_base_id FK "composite FK with org_id"
        text filename
        text content_hash "unique per KB"
        enum status "pending|processing|ready|failed"
        text error_message
        int chunk_count
    }
    document_chunks {
        uuid id PK
        uuid org_id FK
        uuid knowledge_base_id
        uuid document_id FK "composite FK with org_id, kb_id"
        int chunk_index
        text content
        vector embedding "768 dims, HNSW cosine"
    }
    customers {
        uuid id PK
        uuid org_id FK
        text email "unique per org"
    }
    orders {
        uuid id PK
        uuid org_id FK
        uuid customer_id FK
        text order_number "unique per org"
        enum status
        int total_cents
        jsonb items
    }
    conversations {
        uuid id PK
        uuid org_id FK
        uuid customer_id FK
        enum status "open|escalated|closed"
    }
    messages {
        uuid id PK
        bigint seq "insertion order"
        uuid conversation_id FK
        enum role "user|assistant|tool"
        text content
        jsonb tool_calls
        text tool_call_id
        jsonb citations
        int total_tokens
        int prompt_version
    }
    conversation_summaries {
        uuid id PK
        uuid conversation_id FK
        text summary
        uuid last_message_id FK
    }
    tickets {
        uuid id PK
        uuid org_id FK
        enum kind "support|escalation"
        enum priority
        enum status
    }
    tool_executions {
        uuid id PK
        uuid org_id FK
        text idempotency_key "unique per org"
        enum status "pending|succeeded|failed"
        jsonb result
    }
```

## Multi-tenancy strategy

Shared database, shared tables, an `org_id` column on every tenant-owned table. Isolation is
enforced in layers:

1. **Authentication identifies the tenant**: the `x-api-key` header is hashed and looked up;
   the middleware sets `req.tenant`. Controllers take the org id only from there.
2. **Every repository query filters by `org_id`**, including lookups by primary key, so another
   tenant's id is simply not found (404, never 403).
3. **Retrieval filters by `org_id` inside the SQL** of the vector search (and optionally by
   knowledge base ids), never after it.
4. **Tools are scoped by the platform**: the tool context (org, customer, conversation) comes
   from the authenticated request, not from the LLM. `get_order_status` only searches the
   verified customer's orders.
5. **The database enforces it too**: composite foreign keys make Postgres reject a document or
   chunk whose `org_id` differs from its parent's.

Tests prove that org B can't retrieve org A's chunks (even near-identical ones, even when
naming A's knowledge base ids) and can't read or change any of A's resources.

## Idempotency strategy

| Risk | Protection |
| --- | --- |
| Same file uploaded twice | `UNIQUE (knowledge_base_id, content_hash)` -> 409 with the existing id |
| Same document queued twice | BullMQ `jobId = documentId` (a duplicate add is ignored while queued/running) |
| Job retried or re-delivered after a crash | Chunks replaced in one transaction (delete + insert + status) |
| LLM repeats a side-effecting tool call | Idempotency key `sha256(conversation + tool + normalized args)`, claimed in `tool_executions` before running; repeats get the stored result |
| Customer asks for a human again and again | At most one open escalation per conversation |
| Client retries a chat message after a 502 | Nothing was stored for the failed turn |

## Memory strategy

- The full history is stored in `messages` (including tool calls and results).
- Sent to the LLM: system prompt + latest summary + the recent messages.
- Messages are sent raw until more than `SUMMARY_TRIGGER_MESSAGES` are unsummarized; then all
  but the last `MEMORY_WINDOW_MESSAGES` are folded into a new summary (one LLM call) stored in
  `conversation_summaries`.
- The window always starts at a user message, so a tool result is never sent without the
  assistant tool call it answers.

## Retry and failure strategy

| Where | Failure | Behaviour |
| --- | --- | --- |
| LLM chat call | 429, 408, 5xx, network | Retry with exponential backoff + jitter (honours `Retry-After`), then fall back to the next provider (Gemini -> Groq), then `502` with a safe message |
| LLM streaming | Fails before any text | Same retry/fallback; after text was sent: `error` event |
| Embeddings (worker) | Temporary errors | Retried per request, then the whole job is retried by BullMQ (3 attempts, 5s/10s backoff) |
| Ingestion | Corrupt PDF, no text, 401 bad key | Permanent: marked `failed` immediately with a reason (`UnrecoverableError`, no retries) |
| Upload | Redis down | Document marked `failed` ("retry with reindex"), `503` |
| Tool handler | Throws | Structured `{ ok: false, error }` back to the LLM; the request doesn't crash |
| Agent loop | Model keeps calling tools | Max 5 LLM calls; the last one forces a text answer |
| Summarization | LLM fails | Logged; this turn uses the recent window only |
| Rate limiter / embedding cache | Redis down | Fail open: requests allowed, cache skipped, warning logged |
| Readiness | Postgres or Redis down | `/health/ready` returns 503 so a load balancer stops routing traffic |
| Shutdown | SIGTERM | API stops accepting connections and finishes requests; worker finishes running jobs |
