# Interview Notes

My plain-language notes on how this project works and why I built it this way.
I update this file at the end of every phase.

| Phase | Status |
| --- | --- |
| 1. Project setup, infra, shared layer, health | Done |
| 2. DB schema, migrations, seed, organizations, knowledge bases | Done |
| 3. Documents + ingestion worker | Pending |
| 4. LLM client + retrieval | Pending |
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
