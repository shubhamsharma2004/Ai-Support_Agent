# AI Customer Support Agent (multi-tenant)

A multi-tenant customer support agent: each organization uploads its own knowledge base
(PDF/TXT), and customers chat with an LLM agent that answers from that knowledge base,
looks up orders, opens tickets and escalates to a human, all through function calling.

> Work in progress. I am building this in phases; this README grows with each phase.
> Design notes: [docs/INTERVIEW_NOTES.md](docs/INTERVIEW_NOTES.md).

## Stack

Node.js 22+, TypeScript (strict), Express 5, PostgreSQL 16 + pgvector, Drizzle ORM,
Redis 7 + BullMQ, Zod, pino, Vitest + Supertest. LLM: Gemini (OpenAI-compatible endpoint)
with Groq as a fallback provider. No LangChain/LlamaIndex: RAG, chunking and the agent
loop are implemented directly.

## Prerequisites

- Node.js 22.12 or newer (see `.nvmrc`)
- Docker Desktop (for Postgres + Redis)
- A free Gemini API key from Google AI Studio (Groq key optional)

## Setup

```bash
npm install
cp .env.example .env        # then fill in ADMIN_API_KEY, LLM_API_KEY, LLM_MODEL, EMBEDDING_MODEL
docker compose up -d        # Postgres (pgvector) on 5432, Redis on 6379
npm run db:migrate          # create the tables
npm run db:seed             # 2 demo orgs with customers, orders and sample documents (re-runnable)
npm run dev                 # API on http://localhost:3000
npm run dev:worker          # in a second terminal: ingests uploaded documents
```

The API and the worker are separate processes. The API stores an upload and queues it
(Redis/BullMQ); the worker extracts the text, chunks it, embeds it and stores the chunks.

`ADMIN_API_KEY` is any random string of 24+ characters, for example:
`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.

Check it is running:

```bash
curl http://localhost:3000/health         # liveness  -> 200 {"status":"ok"}
curl http://localhost:3000/health/ready   # readiness -> 200 when Postgres and Redis are reachable, else 503
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | API with hot reload (tsx) |
| `npm run dev:worker` | Ingestion worker with hot reload |
| `npm run build` / `npm start` / `npm run start:worker` | Compile to `dist/` and run the API / worker |
| `npm run typecheck` | Strict type check, including tests |
| `npm test` | Unit + HTTP tests (no LLM calls, no running infra needed) |
| `npm run db:generate` / `npm run db:migrate` | Drizzle migrations |
| `npm run db:seed` | Reset and recreate the demo organizations (refuses to run in production) |

## Authentication

There are two kinds of callers:

| Caller | Header | Used for |
| --- | --- | --- |
| Platform admin | `x-admin-key: <ADMIN_API_KEY>` | Creating and listing organizations |
| Organization (tenant) | `x-api-key: <org API key>` | Everything else; all data is scoped to that organization |

An organization's API key is returned once, when the organization is created. Only its
SHA-256 hash is stored. The seed script creates two organizations with fixed demo keys
(for local development only):

| Organization | `x-api-key` |
| --- | --- |
| Acme Gadgets | `sa_demo_acme_gadgets_local_dev_key` |
| Evergreen Outfitters | `sa_demo_evergreen_outfitters_local_dev_key` |

## API so far

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/admin/organizations` | admin | Create an organization (returns its API key once) |
| `GET` | `/api/v1/admin/organizations` | admin | List organizations |
| `GET` | `/api/v1/organization` | tenant | The calling organization |
| `GET` | `/api/v1/organization/system-prompt` | tenant | Active system prompt |
| `PUT` | `/api/v1/organization/system-prompt` | tenant | Save a new prompt version and activate it |
| `GET` | `/api/v1/organization/system-prompt/versions` | tenant | All prompt versions, newest first |
| `POST` | `/api/v1/organization/system-prompt/versions/:version/activate` | tenant | Roll back to an earlier version |
| `POST` | `/api/v1/knowledge-bases` | tenant | Create a knowledge base |
| `GET` | `/api/v1/knowledge-bases` | tenant | List knowledge bases |
| `GET` | `/api/v1/knowledge-bases/:kbId` | tenant | Get one |
| `PATCH` | `/api/v1/knowledge-bases/:kbId` | tenant | Rename / change description |
| `DELETE` | `/api/v1/knowledge-bases/:kbId` | tenant | Delete (cascades to its documents, chunks and files) |
| `POST` | `/api/v1/knowledge-bases/:kbId/documents` | tenant | Upload a PDF/TXT (multipart field `file`); 202, processed in the background |
| `GET` | `/api/v1/knowledge-bases/:kbId/documents` | tenant | List documents (`?status=pending\|processing\|ready\|failed`) |
| `GET` | `/api/v1/knowledge-bases/:kbId/documents/:documentId` | tenant | One document, including its processing status |
| `DELETE` | `/api/v1/knowledge-bases/:kbId/documents/:documentId` | tenant | Delete the document, its chunks and its file |
| `POST` | `/api/v1/knowledge-bases/:kbId/documents/:documentId/reindex` | tenant | Process the document again (e.g. after a failure) |
| `POST` | `/api/v1/retrieval/search` | tenant | Semantic search over the org's knowledge bases, with scores (for testing and tuning) |
| `GET` | `/api/v1/customers` | tenant | List customers (`?email=` to find one) |
| `GET` | `/api/v1/customers/:customerId` | tenant | One customer with their orders |
| `GET` | `/api/v1/tickets` | tenant | Support tickets and escalations (`?status=`, `?kind=`, `?conversationId=`) |
| `GET` | `/api/v1/tickets/:ticketId` | tenant | One ticket |
| `PATCH` | `/api/v1/tickets/:ticketId` | tenant | Update a ticket's status |
| `GET` | `/api/v1/tools` | tenant | The tool definitions the LLM receives |
| `POST` | `/api/v1/conversations` | tenant | Start a conversation for a customer |
| `GET` | `/api/v1/conversations` | tenant | List conversations (`?customerId=`) |
| `GET` | `/api/v1/conversations/:conversationId` | tenant | A conversation with its full message history and summary |
| `PATCH` | `/api/v1/conversations/:conversationId` | tenant | Close or reopen a conversation |
| `POST` | `/api/v1/conversations/:conversationId/messages` | tenant | **Chat**: send a message, get the agent's reply (rate limited) |
| `GET` | `/api/v1/usage` | tenant | Token usage totals, by model and by day (`?from=&to=`) |

Uploads are limited to `.pdf` and `.txt` files of up to `MAX_UPLOAD_MB` (10 MB by default).
The file's bytes are checked, not just its name. Uploading the same file twice to one
knowledge base returns 409 with the id of the existing document.

Quick check after seeding:

```bash
curl -H "x-api-key: sa_demo_acme_gadgets_local_dev_key" http://localhost:3000/api/v1/knowledge-bases

# upload a document and watch its status go pending -> processing -> ready
curl -X POST http://localhost:3000/api/v1/knowledge-bases/<kbId>/documents \
  -H "x-api-key: sa_demo_acme_gadgets_local_dev_key" \
  -F "file=@sample-data/acme-gadgets/faq.txt"

curl -X POST http://localhost:3000/api/v1/admin/organizations \
  -H "x-admin-key: $ADMIN_API_KEY" -H "content-type: application/json" \
  -d '{"name": "My Shop"}'
```

## Project layout

I organized the code by feature (vertical slices) rather than by technical layer:

```
src/
  app.ts            Express wiring (middleware, routers, error handler)
  server.ts         HTTP entry point with graceful shutdown
  worker.ts         BullMQ worker entry point (document ingestion)
  config/env.ts     Zod-validated environment
  shared/           Cross-cutting infrastructure: db, redis, queue, llm, storage, logger, errors, middleware
  features/<name>/  routes -> controller -> service -> repository, plus Zod schemas, types, tests
scripts/            Seed script (dev only)
sample-data/        Sample knowledge base documents per demo organization
test/helpers/       Test utilities: in-memory Postgres (PGlite + pgvector), fake embedder, API helpers
```

Tests that need a database run against PGlite, which is real Postgres compiled to
WebAssembly, with the real migrations applied. So `npm test` checks the actual SQL,
constraints and indexes without Docker.
