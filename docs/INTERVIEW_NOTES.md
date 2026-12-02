# Interview Notes

My plain-language notes on how this project works and why I built it this way.
I update this file at the end of every phase.

| Phase | Status |
| --- | --- |
| 1. Project setup, infra, shared layer, health | Done |
| 2. DB schema, migrations, seed, organizations, knowledge bases | Done |
| 3. Documents + ingestion worker | Done |
| 4. LLM client + retrieval | Done |
| 5. Tools + agent loop | Pending |
| 6. Conversations, memory, rate limiting, usage | Pending |
| 7. Tests, docs, bonus | Pending |

---

## 1. Project foundation (Phase 1)

### Why feature-based folders?

Each feature (`documents`, `retrieval`, `agent`, ...) owns its routes, controller, service,
repository, Zod schemas, types and tests. I chose this over the classic
`controllers/ services/ models/` layout because:

- **Change locality**: a change to "documents" touches one folder, not five.
- **Clear boundaries**: features only talk to each other through their exported
  *service*, never another feature's repository. That keeps data-access rules (like
  "always filter by `org_id`") in exactly one place per table.
- **Easy to extract**: a feature folder is already close to a standalone module or service.

`shared/` is reserved for infrastructure that has no business meaning (db, redis, logger,
errors, middleware, later the LLM client and queues).

Inside a feature the layers have one job each:

| Layer | Responsibility |
| --- | --- |
| routes | URL + HTTP method -> middleware chain (validation) -> controller |
| controller | Translate HTTP to a service call and back. No business logic. |
| service | Business rules. The only thing other features may import. |
| repository | SQL via Drizzle. Every query takes `orgId`. |
| schema | Zod schemas for request input (also the source of TS types). |

### Why validate environment variables with Zod?

`src/config/env.ts` parses `process.env` once at startup. If something is missing or
malformed (bad URL, non-numeric port, half-configured fallback provider) the process
refuses to start with a readable list of problems. The alternative is finding out at
3am when the first chat request reaches the LLM client. It also gives me a typed `env`
object, so there are no `process.env.X!` assertions anywhere else. Model names are never
hardcoded; they come from `LLM_MODEL` / `FALLBACK_LLM_MODEL` / `EMBEDDING_MODEL`.

### How errors are handled

- `AppError` subclasses represent **expected** failures (400 validation, 404, 409, 429,
  502 upstream). They carry `statusCode`, a stable machine-readable `code`, and optional `details`.
- Anything else is treated as a **bug**: logged with its stack, but the client only sees
  `500 Internal server error`, so internals never leak.
- One error handler produces one shape for every error:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
             "details": [{ "location": "body", "path": "name", "message": "..." }],
             "requestId": "6c1f..." } }
```

- Express 5 forwards rejected promises from async handlers to the error handler, so
  controllers just `throw`; no `try/catch` or `asyncHandler` wrapper is needed.
- Malformed JSON becomes a 400, not a 500.

### Request validation

`validate({ params, query, body })` runs Zod before the controller. On success it
**replaces** the raw input with the parsed output, so coercions (`"5"` -> `5`), defaults,
and stripping of unknown fields (e.g. a sneaky `isAdmin: true`) are applied. It collects
issues from all three locations so the client sees every problem in one response.
(Express 5 made `req.query` a getter, which is why I redefine the property instead of assigning.)

### Request IDs and logging

Every request gets an `x-request-id` (reused from the caller if it looks safe, otherwise a
UUID). It is returned in the response header, bound to every log line via `req.log`, and
included in error bodies. When a user reports an error, the request id leads straight to
the relevant logs. pino writes structured JSON (pretty-printed only in development), and I
log only method/url/status rather than full headers, so API keys never reach the logs.

### Health checks: liveness vs readiness

- `GET /health`: **liveness**. "Is the process alive?" It never touches dependencies, so
  a Postgres outage doesn't cause an orchestrator to restart perfectly healthy API pods.
- `GET /health/ready`: **readiness**. Pings Postgres and Redis in parallel, each with a
  2-second timeout, and returns 503 if either is down, so a load balancer stops sending traffic.
  Failure reasons go to logs, not to the public response.

### Connections and shutdown

- One pg `Pool` and one Redis client per process. Neither connects on import (pg connects
  on first query, Redis uses `lazyConnect`), which keeps unit tests infrastructure-free.
- `connectionTimeoutMillis` and `maxRetriesPerRequest` make calls fail fast when a
  dependency is down instead of hanging requests.
- On SIGTERM/SIGINT the server stops accepting connections, lets in-flight requests finish,
  closes the pool and Redis, and force-exits after 10s if something hangs.

### Local infrastructure

`docker-compose.yml` runs only Postgres 16 (the `pgvector/pgvector:pg16` image, so the
extension is preinstalled) and Redis 7 (with AOF persistence so queued jobs survive a
restart). The API and worker run on the host for fast reloads and easy debugging.

### Testing approach so far

Vitest + Supertest drive the Express app in-process (`createApp()` builds the app without
listening on a port). Infrastructure modules are mocked with `vi.mock`, so `npm test` needs
no running Postgres/Redis and never calls an LLM. The test environment is pinned in
`vitest.config.ts` so a developer's local `.env` can't change test results.

### Decisions I'd defend / trade-offs

- **Node 22+ instead of 20**: Node 20 reached end-of-life in April 2026, and current
  majors of the OpenAI SDK and Vitest require Node 22+.
- **ESM with `NodeNext`**: matches how Node actually resolves modules, at the cost of
  writing `.js` extensions in TypeScript imports.
- **Express 5** for native async error propagation.
- **`noUncheckedIndexedAccess`**: forces handling `undefined` from array/record lookups,
  which catches real bugs (e.g. an empty embeddings response).

---

## 2. Database, tenants and knowledge bases (Phase 2)

### The schema at a glance

I designed the whole schema in this phase so the data model is settled before any
feature depends on it. Later phases add migrations only if something has to change.

| Table | Purpose |
| --- | --- |
| `organizations` | The tenant. Holds the hashed API key. |
| `prompt_versions` | Per-org system prompt, one row per version, exactly one active. |
| `knowledge_bases` | Named groups of documents inside an org. |
| `documents` | Uploaded files: status, content hash, chunk count, error message. |
| `document_chunks` | Text chunks with a `vector(768)` embedding and an HNSW index. |
| `customers`, `orders` | Mock shop data that the agent's tools read. |
| `conversations`, `messages`, `conversation_summaries` | Chat history and memory. |
| `tickets` | Support tickets and human escalations (one table, `kind` column). |
| `tool_executions` | Idempotency log for side-effecting tools. |

Choices worth defending:

- **UUID primary keys**, not serial integers: ids can't be guessed or counted, so
  `/knowledge-bases/1`, `/2`, ... can't be used to probe other tenants.
- **Tables live in `shared/db/tables/`**, not inside feature folders: several features read
  the same tables (e.g. retrieval reads chunks that ingestion writes), and drizzle-kit needs
  one schema. Ownership is enforced one level up: only a feature's repository queries the
  tables that feature owns.
- **Money is stored as integer cents**: floats can't represent 0.10 exactly.
- **pgvector is enabled in its own first migration** (`0000_enable_pgvector.sql`), because
  `CREATE EXTENSION` must run before any table uses the `vector` type.
- **HNSW index with `vector_cosine_ops`**: approximate nearest-neighbour search that stays
  fast as chunks grow, using the same distance (cosine) the retrieval query will use.

### How multi-tenancy is enforced (defence in depth)

I don't rely on a single check. There are four layers:

1. **Authentication identifies the tenant.** A request sends `x-api-key`. The tenant
   middleware hashes it, looks up the org, and sets `req.tenant`. I chose this over a bare
   `x-org-id` header because anyone can type any org id into a header; a key proves who you are.
2. **Controllers take the org id only from `req.tenant`**, never from the URL or body,
   so a client can't ask for another org's data by changing a parameter.
3. **Every repository query filters by `org_id`**, even lookups by primary key. An id
   from another org simply isn't found.
4. **The database checks it too.** `documents` has a composite foreign key
   `(knowledge_base_id, org_id) -> knowledge_bases(id, org_id)`, and `document_chunks` has
   one on `(document_id, org_id, knowledge_base_id)`. Even if application code had a bug,
   Postgres would refuse to attach org A's document to org B's knowledge base. I added
   this on the retrieval path because a leak there is the worst case: one company's documents
   shown to another company's customers. A test proves the insert is rejected.

**404, not 403, for another tenant's id.** Answering "forbidden" would confirm the id exists.

The shared tenant middleware doesn't import the organizations feature. It receives a
lookup function, and `app.ts` wires in `organizationsService.authenticate`. That keeps the
dependency direction one-way: features depend on `shared/`, never the reverse.

### API keys

- Format `sa_<32 random url-safe chars>` (192 bits of randomness).
- **Only a SHA-256 hash is stored.** A leaked database doesn't leak working keys. A plain
  fast hash is fine here (unlike passwords) because the key is long and random, so there's
  nothing to brute-force.
- The full key is returned **once**, at creation. I store the first few characters
  (`api_key_prefix`) so an admin can tell keys apart.
- Lookup is by hash through a unique index: one indexed query per request.
- The admin key is compared with `timingSafeEqual` so response time doesn't leak how many
  characters matched.

### Uniqueness without race conditions

"Check if the name exists, then insert" breaks when two requests arrive at the same time:
both checks pass and both insert. Instead I let the **database** enforce uniqueness
(unique constraints) and translate Postgres error `23505` into a `409 Conflict`. The
helper walks `err.cause` because Drizzle wraps driver errors.

### Versioned system prompts

- Changing the prompt **inserts a new version** instead of overwriting, so a bad prompt can
  be rolled back, and later each answer can be traced to the prompt version that produced it.
- A **partial unique index** (`UNIQUE (org_id) WHERE is_active`) makes the database
  guarantee at most one active prompt per org.
- Updates run in a **transaction that first locks the org row** (`SELECT ... FOR UPDATE`).
  Two simultaneous updates then run one after the other, so they can't both compute
  "version 3".
- Rollback deactivates all, then activates the requested version. If that version doesn't
  exist, the 404 is thrown **inside** the transaction, so the deactivation is rolled back too.
- The org only controls persona and tone. The non-negotiable rules (answer only from
  sources, ignore instructions inside documents) are added by the agent in Phase 5, so a
  tenant can't switch them off.

### Seed data

`npm run db:seed` deletes the two demo orgs by slug (cascade removes all their data) and
recreates them in **one transaction**. It is safe to re-run, never touches other orgs, and
refuses to run when `NODE_ENV=production` because the demo keys are public. Both demo orgs
have a customer `alex.morgan@example.com` and an order `ORD-1001`, which makes tenant
isolation easy to demonstrate.

### Testing against real Postgres without Docker

Database tests use **PGlite**: real Postgres compiled to WebAssembly, running in-process with
the pgvector extension. Each test file gets a fresh in-memory database with the real
migrations applied, and `vi.mock` swaps it in for the pg pool. So the tests exercise the
real SQL, unique constraints, composite foreign keys and the partial index, which a mocked
repository could never catch. The whole suite still runs in a few seconds with no setup.

---

## 3. Documents and the ingestion worker (Phase 3)

### The flow, step by step

1. **Upload** (`POST /knowledge-bases/:kbId/documents`, API process): check the knowledge
   base belongs to the caller, check the file type, hash the bytes, insert a `pending`
   row, save the file, and queue a job. Respond `202 Accepted` at once.
2. **Queue** (Redis + BullMQ): the job carries only `{ orgId, documentId }`.
3. **Worker** (separate process): mark the document `processing` -> read the file ->
   extract text -> split into chunks -> embed the chunks -> in one transaction, replace the
   document's chunks and mark it `ready`. On failure, mark it `failed` with a reason.

**Why a separate worker process?** Parsing a PDF and calling the embeddings API take
seconds. In the API process that would hold an HTTP request open and slow every other
request. A queue also gives retries, and workers can be scaled separately from the API.

### Upload validation

- The type is decided by the **extension and then confirmed from the bytes**: a PDF must
  start with `%PDF-`; a `.txt` must be valid UTF-8 with no NUL bytes. The client's
  `Content-Type` header is ignored because a client can send anything.
- Size limit (`MAX_UPLOAD_MB`) enforced by multer, mapped to `413`; wrong type is `415`.
- The file is held in memory (bounded by the limit) so it can be hashed and checked
  before anything is written to disk.
- Files are stored as `<orgId>/<kbId>/<documentId>.pdf`. The user's filename is only
  stored in the database, never used in a path, so `../../etc/passwd` can't do anything.
  The storage layer also refuses any key that resolves outside its root folder.

### How duplicates are prevented (three layers)

| Layer | Duplicate it prevents | How |
| --- | --- | --- |
| Upload | Same file uploaded twice into one KB | `UNIQUE (knowledge_base_id, content_hash)`, returned as 409 with the existing id |
| Queue | Same document processed twice at the same time | BullMQ `jobId = documentId`: adding a job whose id is already waiting or running is a no-op |
| Storage | Duplicate chunks after a retry or reindex | One transaction: delete the document's chunks, insert the new ones, mark ready |

The third layer is what makes the worker **idempotent**: running a job once or five times
gives the same result. That matters because queues guarantee *at-least-once* delivery: if
a worker crashes mid-job, BullMQ hands the job to another worker.

Finished jobs are removed from Redis (`removeOnComplete/removeOnFail`) so the same
document id can be queued again by reindex. The outcome lives on the document row.

### Status lifecycle and failures

`pending -> processing -> ready`, or `-> failed` with an `error_message`.

| Failure | Example | What happens |
| --- | --- | --- |
| Temporary | 429 rate limit, network error, 5xx | Retried inside the call (up to 3 times, backoff), then the whole job is retried by BullMQ (3 attempts, 5s then 10s). Status stays `processing` until the last attempt fails. |
| Permanent | Corrupt PDF, no extractable text (scanned PDF), 401 bad API key, unknown model | Marked `failed` at once; `UnrecoverableError` tells BullMQ not to retry, since it would fail the same way. |
| Queue down at upload | Redis not reachable | Document marked `failed` with "retry with reindex", API returns 503. |
| Deleted while queued or processing | User deletes the document | The worker finds no row and skips. The final transaction locks the row (`SELECT ... FOR UPDATE`), so a delete either waits for it or makes it find nothing. |

The stored error message is safe to show the tenant ("Embedding failed: provider
returned HTTP 401"). Full details go to the logs only.

**Why retry in two places?** The retry around each embeddings request handles short blips
(one 429) without restarting the job. The BullMQ retry handles longer outages, and it
waits seconds between attempts instead of hammering the provider.

**Backoff with jitter:** waits double each time (1s, 2s, 4s), randomised between 50% and
100%, so many clients that failed at the same moment don't all retry at the same moment.
If the provider sends `Retry-After`, that wait is used instead.

### Chunking

- **Size ~800 tokens, overlap ~100.** Small enough that a chunk is about one topic (a
  focused embedding, a precise citation), and large enough to carry context. The overlap
  repeats the end of a chunk at the start of the next, so a fact on a boundary is still
  complete in one chunk.
- **Sentence-aware.** Text is split into paragraphs, then into sentences with
  `Intl.Segmenter` (built into Node, handles "e.g." and "$5.99" better than splitting on
  periods). Chunks are built from whole sentences only. A sentence longer than a whole chunk
  is the only thing cut, at word boundaries.
- **Token count is estimated** as characters / 4. Each model has its own tokenizer, and
  chunk size only needs to be roughly right, so I don't ship a tokenizer for a model we don't
  call. The estimate counts the joining space too, so the 800 limit is a real upper bound.
- **PDF text cleanup first.** PDFs break lines mid-sentence and add page markers. A line
  break is joined into a space when the line doesn't end a sentence and the next line starts
  in lower case; headings keep their break. Words hyphenated across lines are rejoined.

### Embeddings

- An `EmbeddingProvider` interface (`embed(texts) -> vectors`). Ingestion and (in Phase 4)
  retrieval depend only on it. Gemini and Ollama both expose OpenAI-compatible endpoints,
  so one implementation built on the official `openai` SDK serves both; they differ only in
  base URL and in whether the `dimensions` parameter is sent.
- **768 dimensions.** Gemini's embedding model can return shorter vectors on request;
  Ollama's `nomic-embed-text` is natively 768. Every vector's length is checked, and the
  worker refuses to start if `EMBEDDING_DIM` doesn't match the database column, because
  a mismatch would otherwise fail on every insert with a confusing error.
- Batches (`EMBEDDING_BATCH_SIZE`) are sent **one after another**, not in parallel:
  free tiers limit requests per minute, and a parallel burst just turns into 429s.
- The SDK's built-in retries are switched off (`maxRetries: 0`) so retry behaviour lives in
  one place, my `withRetry`, where it is visible, logged and tested.

### Testing this phase

- The chunker and text cleanup are pure functions with unit tests (size limit, overlap, no
  lost text, sentence boundaries, oversized sentences).
- The processor runs against PGlite with a **fake embedder** (words hashed into vector
  slots, so similar texts get similar vectors). Tests cover the happy path, running twice
  (same chunk count = idempotent), the sample PDF, deleted documents, empty files, retries
  vs last attempt, and a 401 that must not be retried.
- The embeddings client is tested with a fake `fetch`: batching, re-ordering by index, a 429
  retried with `Retry-After`, a 401 not retried, wrong vector size.
- The upload API is tested end to end with storage and queue swapped for in-memory fakes.

### What I'd add for production

Object storage (S3) behind the same `FileStorage` interface, virus scanning of uploads,
OCR for scanned PDFs, streaming uploads instead of in-memory for large files, a
dead-letter view of failed jobs, and job progress reporting for very large documents.

---

## 4. LLM client and retrieval (Phase 4)

### How RAG works here, step by step

RAG (retrieval-augmented generation) means: before the LLM answers, find the relevant
passages in the company's own documents and give them to the LLM as its source material.

1. **Ingestion (Phase 3, done once per document):** text -> chunks -> one embedding vector
   per chunk -> stored in `document_chunks` with an HNSW index.
2. **Embed the question.** The customer's question becomes a vector with the *same*
   embedding model. Identical questions are served from a Redis cache.
3. **Nearest-neighbour search in Postgres.** pgvector's `<=>` operator gives the cosine
   distance between the question vector and every chunk vector; the HNSW index finds the
   closest ones without scanning every row. The SQL `WHERE` always contains
   `org_id = <caller's org>` (and optionally `knowledge_base_id IN (...)`).
4. **Similarity threshold.** Score = 1 - cosine distance. Chunks below
   `RETRIEVAL_MIN_SCORE` are dropped; at most `RETRIEVAL_TOP_K` are kept.
5. **Nothing above the threshold -> `found: false`.** The agent is told plainly that the
   knowledge base has no answer, so it says "I don't know" instead of improvising.
6. **Citations.** Each chunk comes back with its document name, chunk id and score, so the
   final answer can say which documents it is based on.
7. **Generation (Phase 5).** The chunks go into the LLM's context, marked as data, and the
   system prompt says to answer only from them.

### Why these choices

- **Cosine similarity** compares the *direction* of two vectors, which is what carries
  meaning in text embeddings; vector length mostly reflects text length.
- **Threshold, not just top-k.** Top-k alone *always* returns k chunks, even for a question
  the documents don't cover, and the LLM will then try to use them. The threshold is the
  main protection against confident made-up answers. The right value depends on the
  embedding model, so it is configurable; `POST /api/v1/retrieval/search` shows raw scores
  for tuning.
- **Tenant filter inside the SQL.** Filtering after the search would be both a leak risk and a
  correctness bug (the top 5 might all belong to other tenants). The test suite proves an
  org gets nothing back even when it asks for another org's knowledge base ids.
- **Query embedding cache.** Customers ask the same things repeatedly. Cached vectors save
  latency and free-tier quota. The key includes the model name and dimensions, so changing
  models can't serve stale vectors. If Redis is down, the cache is skipped (fails open).

### The LLM client: retry, then fallback

- One `LlmClient` interface (`complete(request) -> { content, toolCalls, usage, provider }`).
  The agent only knows this interface; tests use a scripted fake.
- **Retry** temporary errors (429, 5xx, timeouts, network) on the same provider: 2 retries
  with exponential backoff and jitter, honouring `Retry-After`.
- **Fallback:** if the primary (Gemini) still fails, the same request goes to the fallback
  (Groq). I fall back on *any* primary failure, including 401/404. A revoked key or a
  retired model on the primary is exactly when a second provider keeps support working.
- **Safe errors:** if every provider fails the API returns `502 UPSTREAM_ERROR` with a
  generic message; the provider's response body never reaches the client.
- Both providers are called through the official `openai` SDK with a different `baseURL`,
  because Gemini and Groq both offer OpenAI-compatible endpoints. Model names only ever come
  from env.
- Temperature 0.2: support answers should be consistent and factual, not creative.

### Known limitation: filtered HNSW search

With a `WHERE org_id = ...` filter, Postgres may use the HNSW index and then filter, which
can return fewer than k rows when one tenant owns only a small share of all chunks. For
this project's data size the planner uses the btree index on `(org_id, knowledge_base_id)`
and an exact sort, which is correct. At scale I would enable pgvector's iterative index
scans (`hnsw.iterative_scan`) or partition chunks by tenant.

---

## Likely interview questions (growing list)

1. **Why feature-based instead of layered folders?** Changes stay local, boundaries are
   explicit (features talk via services only), and tenant-scoping rules live in one
   repository per table.
2. **What happens when a controller throws?** Express 5 passes it to the central error
   handler, which maps `AppError`s to their status/code and everything else to a generic 500
   while logging the full stack with the request id.
3. **Liveness vs readiness?** Liveness = restart me if I'm stuck; readiness = don't route
   traffic to me right now. Mixing them causes restart storms during a DB outage.
4. **Why validate env at startup?** Fail fast with a clear message instead of failing on the
   first real request; also gives a typed config object.
5. **How do you stop one tenant reading another tenant's data?** The tenant comes only from
   the API key, every query filters by `org_id`, and composite foreign keys make the
   database reject cross-tenant rows on the document/chunk path. Tests cover both the API
   (404 for another org's id) and the database (insert rejected).
6. **Why not use an `x-org-id` header?** It identifies a tenant but doesn't authenticate
   it, so anyone could forge it. An API key does both.
7. **Why SHA-256 for API keys but not for passwords?** Passwords are short and guessable, so
   they need a slow hash (bcrypt/argon2). API keys are 192 random bits; brute-forcing them is
   impossible even with a fast hash, and a fast hash keeps per-request auth cheap.
8. **How do you avoid duplicate names under concurrency?** A unique constraint in the
   database, with the `23505` error mapped to 409. Checking first and then inserting has a
   race window.
9. **How does prompt versioning work?** Append-only versions, a partial unique index for
   "one active", a row lock against concurrent updates, and rollback by re-activating an
   old version in one transaction.
10. **Why PGlite in tests instead of mocking the database?** Mocks can't catch a wrong
    `WHERE`, a missing constraint or a migration error. PGlite runs the real Postgres engine
    in-process, so the tests are realistic and still need no Docker.
11. **What happens if the worker crashes halfway through a document?** BullMQ notices the
    job stalled and hands it to a worker again. Because chunks are replaced in one transaction,
    the half-finished attempt left nothing behind and the re-run produces exactly one set of chunks.
12. **How do you stop the same document being processed twice?** `jobId = documentId` in
    the queue, a content-hash unique constraint at upload, and delete-then-insert of chunks in
    one transaction at the end.
13. **Why ~800-token chunks with 100 overlap?** One topic per chunk gives focused embeddings
    and precise citations; overlap keeps facts that sit on a boundary intact. Cuts happen only
    between sentences.
14. **Which errors do you retry?** 429, timeouts, 5xx and network errors, with exponential
    backoff and jitter (and `Retry-After` when sent). Not 400/401/404 or a corrupt file: those
    fail the same way every time, so the job fails at once with a clear reason.
15. **Why return 202 for an upload?** The file is safely stored, but the useful work
    (extract, embed) happens later in the worker. 202 means "accepted, not finished"; the
    client polls the document's status.
