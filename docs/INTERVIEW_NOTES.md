# Interview Notes

My plain-language notes on how this project works and why I built it this way.
I update this file at the end of every phase.

| Phase | Status |
| --- | --- |
| 1. Project setup, infra, shared layer, health | Done |
| 2. DB schema, migrations, seed, organizations, knowledge bases | Pending |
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
