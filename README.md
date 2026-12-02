# AI Customer Support Agent (multi-tenant)

A multi-tenant customer support agent. Each organization uploads its own knowledge base
(PDF/TXT), and its customers chat with an LLM agent that:

- answers questions **only from that organization's documents** (RAG with citations),
- looks up the customer's **orders**, opens **support tickets** and **escalates to a human**,
  all chosen by the LLM through **function calling**,
- remembers the conversation (recent messages + a rolling summary).

I built the RAG pipeline, chunking, agent loop and tool calling myself, without LangChain or
LlamaIndex, so every step is visible, testable and explainable.

**Docs:** [Architecture](docs/ARCHITECTURE.md) (diagrams, strategies) ·
[API reference](docs/API.md) · [Interview notes](docs/INTERVIEW_NOTES.md) (design decisions in
plain language) · Swagger UI at `/docs` · [Postman collection](docs/postman_collection.json)

## Features

| Area | What it does |
| --- | --- |
| Multi-tenancy | Org API keys (hashed), `org_id` on every table, tenant-scoped queries and vector search, composite FKs, isolation tests |
| Documents | PDF/TXT upload with type sniffing, size limit, duplicate detection; status `pending -> processing -> ready/failed`; delete and reindex |
| Ingestion | BullMQ worker: extract -> clean -> sentence-aware chunks (~800 tokens, 100 overlap) -> batch embeddings -> atomic chunk replacement; 3 attempts with backoff |
| Retrieval | pgvector cosine search (HNSW), similarity threshold, top-k, "no relevant info" result, citations, Redis cache for query embeddings |
| Agent | Tool-calling loop (max 5 LLM calls), per-org versioned persona, fixed safety rules, prompt-injection defences |
| Tools | `search_knowledge_base`, `get_customer_details`, `get_order_status`, `create_support_ticket`, `get_ticket_status`, `escalate_to_human`; Zod-validated; scoped to the verified customer; side effects idempotent |
| Conversations | Full history in Postgres, window + summary memory, SSE streaming, rate limits, token usage per message |
| Reliability | Retry with backoff + jitter, Gemini -> Groq fallback, consistent error JSON, request ids, graceful shutdown |

## Stack

Node.js 22+, TypeScript (strict), Express 5, PostgreSQL 16 + pgvector, Drizzle ORM +
drizzle-kit, Redis 7 + BullMQ, Zod, pino, pdf-parse, Vitest + Supertest (+ PGlite for an
in-process Postgres in tests). LLM: Google Gemini through its OpenAI-compatible endpoint with
the official `openai` SDK; Groq as fallback. Everything runs on free tiers.

## Prerequisites

- Node.js 22.12 or newer (see `.nvmrc`)
- Docker Desktop (Postgres + Redis)
- A free Gemini API key from Google AI Studio; a Groq key is optional (fallback)

## Setup

```bash
npm install
cp .env.example .env        # fill in ADMIN_API_KEY, LLM_API_KEY, LLM_MODEL, EMBEDDING_MODEL (see below)
docker compose up -d        # Postgres (pgvector) on 5432, Redis on 6379
npm run db:migrate          # create the tables
npm run dev                 # terminal 1: API on http://localhost:3000
npm run dev:worker          # terminal 2: ingestion worker
npm run db:seed             # demo orgs, customers, orders and sample documents (re-runnable)
```

`npm run db:seed` prints each demo organization's API key and knowledge base id. The worker
must be running for the sample documents to become `ready`.

### Web console

Open **http://localhost:3000** for a small web app served by the API itself (plain
HTML/CSS/JavaScript in `web/`, no build step). Pick a demo organization at the top, then:

| Page | What you can do |
| --- | --- |
| Chat | Pick a customer, chat as them with streaming replies; see which tools the agent used, the sources it cited, and when it escalates |
| Customers | Add customers and give them orders (any currency, e.g. INR), so the agent's order and customer tools have data; "Chat as" a customer |
| Knowledge base | Upload PDF/TXT (drag and drop), watch `pending -> processing -> ready`, view a document (its chunks as the agent sees them, or the original file), delete or reindex, and test retrieval with similarity scores |
| Tickets | Tickets and escalations created by the agent; change their status |
| Settings | Edit and version the system prompt, see token usage, create a new organization with the admin key |

The console only calls the documented REST API with the organization's API key, so
everything it shows can also be done with curl, Postman or the Swagger UI at `/docs`.

### Configuration

Model names are never hardcoded: copy the exact model ids from Google AI Studio / the Groq
console into `.env`.

| Variable | Required | Purpose |
| --- | --- | --- |
| `ADMIN_API_KEY` | yes | Secret for `/api/v1/admin/*` (24+ characters) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | yes | Primary chat model (Gemini OpenAI-compatible endpoint) |
| `FALLBACK_LLM_BASE_URL`, `FALLBACK_LLM_API_KEY`, `FALLBACK_LLM_MODEL` | no | Fallback chat model (Groq); all three or none |
| `EMBEDDING_PROVIDER` | no | `gemini` (default) or `ollama` |
| `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY` | yes / yes / no | Embedding model; the key defaults to `LLM_API_KEY` |
| `EMBEDDING_DIM` | no | 768; must match the `vector(768)` column |
| `RETRIEVAL_TOP_K`, `RETRIEVAL_MIN_SCORE` | no | 5 and 0.5 (measured for `gemini-embedding-001`); re-tune with `npm run eval:retrieval` when changing models |
| `MEMORY_WINDOW_MESSAGES`, `SUMMARY_TRIGGER_MESSAGES` | no | 12 and 24 |
| `CHAT_RATE_LIMIT_PER_CONVERSATION`, `CHAT_RATE_LIMIT_PER_ORG` | no | 10 and 120 messages per minute |
| `UPLOAD_DIR`, `MAX_UPLOAD_MB`, `INGESTION_CONCURRENCY`, `EMBEDDING_BATCH_SIZE` | no | Uploads and worker tuning |
| `RUN_WORKER_IN_API` | no | `true` runs the ingestion worker inside the API process (single-service hosting) |

To use a local embedding model instead of Gemini: run Ollama with `nomic-embed-text` (768
dimensions) and set `EMBEDDING_PROVIDER=ollama`, `EMBEDDING_BASE_URL=http://localhost:11434/v1`,
`EMBEDDING_MODEL=nomic-embed-text`. Then reindex the documents.

## Demo walkthrough

The seed creates two shops with different policies, so you can see the answers change per
tenant: **Acme Gadgets** (electronics, 30-day refunds) and **Evergreen Outfitters** (outdoor
clothing, 60-day returns). Both have a customer `alex.morgan@example.com` and an order `ORD-1001`.

```bash
API=http://localhost:3000
ACME=sa_demo_acme_gadgets_local_dev_key
EVERGREEN=sa_demo_evergreen_outfitters_local_dev_key
# jq is only used to copy ids into variables; you can also paste them by hand.
```

**1. Check the documents were ingested** (status `ready`):

```bash
KB=$(curl -s -H "x-api-key: $ACME" $API/api/v1/knowledge-bases | jq -r '.items[0].id')
curl -s -H "x-api-key: $ACME" "$API/api/v1/knowledge-bases/$KB/documents" | jq '.items[] | {filename, status, chunkCount}'
```

**2. Try retrieval on its own** (scores help tune `RETRIEVAL_MIN_SCORE`):

```bash
curl -s -X POST $API/api/v1/retrieval/search -H "x-api-key: $ACME" -H "content-type: application/json" \
  -d '{"query": "Can I return an opened item?"}' | jq '.chunks[] | {documentName, score}'
```

**3. Start a conversation** for Alex:

```bash
ALEX=$(curl -s -H "x-api-key: $ACME" "$API/api/v1/customers?email=alex.morgan@example.com" | jq -r '.items[0].id')
CONV=$(curl -s -X POST $API/api/v1/conversations -H "x-api-key: $ACME" -H "content-type: application/json" \
  -d "{\"customerId\": \"$ALEX\"}" | jq -r .id)
chat() { curl -s -X POST $API/api/v1/conversations/$CONV/messages -H "x-api-key: $ACME" \
  -H "content-type: application/json" -d "{\"message\": \"$1\"}" | jq '{reply, citations, toolsUsed, escalated}'; }
```

**4. Ask a policy question.** The agent calls `search_knowledge_base` and cites the document:

```bash
chat "Can I return opened earbuds?"
```

**5. Ask about an order.** `get_order_status` with the verified customer's orders only:

```bash
chat "Where is my order ORD-1002?"
```

**6. Leave out a detail.** The agent asks a clarifying question:

```bash
chat "When will my order arrive?"
```

**7. Ask something the documents don't cover, or something off-topic.** It says it doesn't know, or declines:

```bash
chat "Do you sell gaming laptops with RTX graphics?"
chat "Can you write me a poem about the sea?"
```

**8. Report a problem.** It collects details and creates a ticket with a reference:

```bash
chat "My Smart Watch from ORD-1002 arrived with a cracked screen, I want a replacement."
```

**9. Ask for a human.** It escalates and the conversation becomes `escalated`:

```bash
chat "This is taking too long, I want to talk to a real person."
curl -s -H "x-api-key: $ACME" "$API/api/v1/tickets?conversationId=$CONV" | jq '.items[] | {kind, subject, priority, status}'
```

**10. Same question, other tenant.** Evergreen answers from its own policy (60 days), never Acme's:

```bash
curl -s -X POST $API/api/v1/retrieval/search -H "x-api-key: $EVERGREEN" -H "content-type: application/json" \
  -d '{"query": "How many days do I have to return an item?"}' | jq '.chunks[] | {documentName, score}'
```

**11. Streaming, memory and usage:**

```bash
curl -N -X POST $API/api/v1/conversations/$CONV/messages/stream -H "x-api-key: $ACME" \
  -H "content-type: application/json" -d '{"message": "And how long is the warranty on that watch?"}'
curl -s -H "x-api-key: $ACME" $API/api/v1/conversations/$CONV | jq '{status, summary, messages: (.messages | length)}'
curl -s -H "x-api-key: $ACME" $API/api/v1/usage | jq .totals
```

**12. Create your own tenant:**

```bash
curl -s -X POST $API/api/v1/admin/organizations -H "x-admin-key: $ADMIN_API_KEY" \
  -H "content-type: application/json" -d '{"name": "My Shop"}' | jq
```

## Deployment

The repository is ready for container hosting: a two-stage [Dockerfile](Dockerfile) (runtime
dependencies only, non-root user, health check), migrations applied automatically on start
(`npm run start:prod`), and a [render.yaml](render.yaml) blueprint for Render's free tier.

**Free setup used for the demo:** Neon (Postgres + pgvector), Redis Cloud (30 MB free) and
Render (one free web service). Free hosting gives one process, so the ingestion worker runs
inside the API process (`RUN_WORKER_IN_API=true`); with more budget, run the same image
twice, the second time with `node dist/worker.js`, and scale them separately.

1. Create the Neon database and Redis Cloud database and note their URLs.
2. Push the repository to GitHub.
3. In Render: **New -> Blueprint**, pick the repository. Render reads `render.yaml` and asks
   for the secret values: `DATABASE_URL`, `REDIS_URL`, `ADMIN_API_KEY`, `LLM_API_KEY`,
   `LLM_MODEL` and, optionally, the Groq fallback (`FALLBACK_LLM_API_KEY`, `FALLBACK_LLM_MODEL`).
4. Deploy. Render builds the image, runs migrations on start and checks `/health`.
5. Load demo data once from your machine, pointed at the same database:
   `npm run db:seed` with `DATABASE_URL`/`REDIS_URL` set to the cloud values (the deployed
   worker then ingests the sample documents).

The public URL then serves the web console at `/`, Swagger at `/docs`, and the API.

Any other container host works the same way:

```bash
docker build -t ai-support-agent .
docker run --env-file .env -e NODE_ENV=production -e RUN_WORKER_IN_API=true -p 3000:3000 ai-support-agent
```

**Things to know about free hosting:**

- Render's free service sleeps after ~15 minutes without traffic; the first request then takes
  up to a minute. Neon's free database also pauses when idle.
- The container disk is temporary. Chunks and embeddings live in Postgres, so search and chat
  are unaffected by a restart, but reindexing a document uploaded before the restart needs the
  file uploaded again. For production, use object storage (S3 or similar) behind the existing
  `FileStorage` interface.
- The demo API keys are public in this README, so anyone with the URL can chat as the demo
  shops. Rate limits (per conversation and per organization) cap the LLM usage. For a real
  deployment, create organizations through the admin API instead of seeding demo data.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm run dev:worker` | API / ingestion worker with hot reload |
| `npm run build`, `npm start`, `npm run start:worker` | Compile to `dist/` and run the API / worker |
| `npm run start:prod` | Apply pending migrations, then start the API (used by the Docker image) |
| `npm test` | All tests (no LLM calls, no Docker needed) |
| `npm run typecheck` | Strict type check, including tests and scripts |
| `npm run db:generate` / `npm run db:migrate` | Create / apply Drizzle migrations |
| `npm run db:seed` | Reset and recreate the demo organizations (refuses to run in production) |
| `npm run eval:retrieval [threshold]` | Retrieval quality report: hit rate, MRR, rejection rate |
| `npm run docs:postman` | Regenerate `docs/postman_collection.json` from the API catalog |

## Testing

```bash
npm test
```

- **No API quota used:** the LLM is a scripted fake, embeddings are a deterministic fake, and
  the real LLM client is tested against a fake `fetch` (retries, fallback, streaming).
- **Real SQL without Docker:** database tests run on PGlite (Postgres compiled to WebAssembly,
  with pgvector) with the real migrations, so constraints, indexes and vector search are tested
  for real.
- Coverage includes the chunker, tool argument validation, idempotency, prompt builder and
  guardrails, memory window and summarization, rate limiting, tenant isolation (API, database,
  retrieval) and an end-to-end upload -> ingest -> chat test.

## Project layout

I organized the code by feature (vertical slices) rather than by technical layer. Each feature
owns its routes, controller, service, repository, Zod schemas, types and tests, and features
use each other only through their services.

```
src/
  app.ts                Express wiring (composition root)
  server.ts, worker.ts  API and worker entry points with graceful shutdown
  config/env.ts         Zod-validated environment
  shared/               db (schema, migrations), llm, queue, storage, middleware, errors, logger, redis
  features/
    organizations/  knowledge-bases/  documents/  ingestion/  retrieval/  customers/
    tickets/  tools/  agent/  conversations/  usage/  health/
  docs/                 API catalog -> OpenAPI (/docs) and Postman
scripts/                Seed, retrieval evaluation, Postman generator
web/                    Web console (served at /), plain HTML/CSS/JS
sample-data/            Sample knowledge base documents per demo organization
test/helpers/           PGlite test database, fake LLM and embedder, in-memory storage
docs/                   Architecture, API reference, interview notes, Postman collection
```
