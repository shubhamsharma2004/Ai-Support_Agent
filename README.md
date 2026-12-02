# AI Customer Support Agent 

**Live demo**

- Web console: https://ai-support-agent-5gzj.onrender.com/
- API documentation (Swagger): https://ai-support-agent-5gzj.onrender.com/docs/

Select **"Acme Gadgets (demo)"** in the console, or use the demo organization API key
`sa_demo_acme_gadgets_local_dev_key` in Swagger (Authorize → `TenantApiKey`). The demo runs
on free hosting, so the first request may take up to a minute while the service wakes up.

## Project overview

A multi-tenant AI customer support system. Each organization (tenant) uploads its own
knowledge base documents (PDF/TXT), and its customers chat with an AI assistant that:

- answers questions **only from that organization's documents** (RAG), with references to
  the source documents, and says so when the information isn't available;
- looks up the customer's **account and orders**, creates **support tickets**, checks their
  **status** and **escalates to a human**, all through LLM **tool/function calling**;
- **asks clarifying questions** when a request is ambiguous and politely declines
  out-of-scope requests;
- **remembers the conversation**: recent messages plus a rolling summary of older ones.

The agent decides on its own how to handle each message: answer directly, search the
knowledge base, call a tool, ask a question, or escalate. Organizations are strictly isolated
from each other. The RAG pipeline, chunking, agent loop and tool calling are implemented
directly, without LangChain or LlamaIndex.

## Features

| Area | What it does |
| --- | --- |
| Multi-tenancy | Organization API keys (stored hashed), `org_id` on every table, every query and the vector search scoped to the organization |
| Knowledge base | Organizations and knowledge bases; PDF/TXT upload with validation and duplicate detection; processing status `pending -> processing -> ready/failed`; view, delete and reindex documents |
| Background processing | Redis + BullMQ worker: extract text -> sentence-aware chunks -> embeddings -> stored in one transaction; retries with backoff; no duplicate jobs or chunks |
| RAG | Semantic search with PostgreSQL + pgvector, similarity threshold, top-k, document references in answers, "no relevant information" handling |
| AI agent | Tool-calling loop, versioned per-organization system prompt on top of a shared platform persona, fixed safety rules, prompt-injection protection |
| Tools | `search_knowledge_base`, `get_customer_details`, `get_order_status`, `create_support_ticket`, `get_ticket_status`, `escalate_to_human`; arguments validated with Zod; duplicate actions prevented |
| Conversations | Chat API, multiple conversations per customer, full history in PostgreSQL, message window + summarization, streaming responses |
| Reliability | LLM retries with backoff, Gemini -> Groq fallback, rate limiting, caching, token usage tracking, consistent error responses |

## Stack

- **Runtime:** Node.js 22+, TypeScript (strict), Express 5
- **Database:** PostgreSQL 16 + pgvector, Drizzle ORM + drizzle-kit migrations
- **Queue and cache:** Redis 7 + BullMQ
- **LLM:** Google Gemini (OpenAI-compatible endpoint, official `openai` SDK), Groq as fallback
- **Validation and logging:** Zod, pino
- **Documents:** pdf-parse
- **Tests:** Vitest + Supertest
- **Web console:** plain HTML, CSS and JavaScript (no build step)

## Prerequisites

- Node.js 22.12 or newer
- PostgreSQL with the pgvector extension and Redis: either locally with Docker Desktop
  (`docker-compose.yml` is included) or free cloud services such as Neon and Redis Cloud
- A free Gemini API key from Google AI Studio (a Groq API key is optional, for the fallback)

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure the environment, then fill in the values in .env:
#    DATABASE_URL, REDIS_URL, ADMIN_API_KEY, LLM_API_KEY, LLM_MODEL, EMBEDDING_MODEL
cp .env.example .env

# 3. Start PostgreSQL + Redis locally (skip when using cloud services)
docker compose up -d

# 4. Create the database tables
npm run db:migrate

# 5. Start the API (terminal 1) and the document worker (terminal 2)
npm run dev
npm run dev:worker

# 6. Load demo data: 2 organizations, customers, orders and sample documents
npm run db:seed
```

The API runs at **http://localhost:3000**; interactive API docs are at
**http://localhost:3000/docs**. The database schema is defined in `src/shared/db/tables/`
and its SQL migrations (including the pgvector setup) are in `src/shared/db/migrations/`.

## Environment configuration

All settings are read from `.env` (copied from [`.env.example`](.env.example), which lists
every variable without secrets) and validated at startup: the app refuses to start with a
clear message if a required value is missing or malformed. Model names are never hardcoded.

**Required**

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (with pgvector), e.g. `postgres://support:support@localhost:5432/support_agent` for Docker |
| `REDIS_URL` | Redis connection string, e.g. `redis://localhost:6379` for Docker |
| `ADMIN_API_KEY` | Secret for creating organizations (`x-admin-key` header). Any random string of 24+ characters, e.g. from `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `LLM_BASE_URL` | Chat model endpoint, default Gemini: `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `LLM_API_KEY` | Gemini API key from Google AI Studio |
| `LLM_MODEL` | Chat model ID from Google AI Studio, e.g. `gemini-flash-lite-latest` |
| `EMBEDDING_BASE_URL` | Embedding endpoint (same Gemini URL by default) |
| `EMBEDDING_MODEL` | Embedding model ID, e.g. `gemini-embedding-001` |

**Optional**

| Variable | Default | Description |
| --- | --- | --- |
| `FALLBACK_LLM_BASE_URL`, `FALLBACK_LLM_API_KEY`, `FALLBACK_LLM_MODEL` | empty | Second model used when the main one fails (e.g. Groq, or another Gemini model). Set all three or none |
| `EMBEDDING_PROVIDER` | `gemini` | `gemini` or `ollama` (local `nomic-embed-text`) |
| `EMBEDDING_API_KEY` | empty | Embedding key; empty reuses `LLM_API_KEY` |
| `EMBEDDING_DIM` | `768` | Vector size; must match the `vector(768)` database column |
| `RETRIEVAL_TOP_K`, `RETRIEVAL_MIN_SCORE` | `5`, `0.5` | Number of chunks retrieved and minimum similarity to count as relevant |
| `MEMORY_WINDOW_MESSAGES`, `SUMMARY_TRIGGER_MESSAGES` | `12`, `24` | Conversation memory: recent messages sent as-is, and when older ones are summarized |
| `CHAT_RATE_LIMIT_PER_CONVERSATION`, `CHAT_RATE_LIMIT_PER_ORG` | `10`, `120` | Chat messages allowed per minute |
| `UPLOAD_DIR`, `MAX_UPLOAD_MB` | `./uploads`, `10` | Where uploaded files are stored, and the size limit |
| `INGESTION_CONCURRENCY`, `EMBEDDING_BATCH_SIZE` | `2`, `32` | Worker parallelism and texts per embedding request |
| `RUN_WORKER_IN_API` | `false` | `true` runs the document worker inside the API process (single-service hosting) |
| `NODE_ENV`, `PORT`, `LOG_LEVEL` | `development`, `3000`, `info` | Standard app settings |

## Running the project

| Command | What it does |
| --- | --- |
| `npm run dev` | API with automatic reload, at http://localhost:3000 |
| `npm run dev:worker` | Document processing worker (run it next to the API) |
| `npm run db:migrate` | Create or update the database tables |
| `npm run db:seed` | Load demo organizations, customers, orders and sample documents (re-runnable; refuses to run in production) |
| `npm test` | Unit and integration tests (no API keys or Docker needed) |
| `npm run build` then `npm run start:prod` | Production: compile, apply pending migrations, start the API |
| `npm run start:worker` | Production worker (or set `RUN_WORKER_IN_API=true` to run it inside the API) |
| `docker build -t ai-support-agent .` | Production Docker image; run with `docker run --env-file .env -p 3000:3000 ai-support-agent` |

**API documentation:** every endpoint with sample requests and responses is in
[docs/API.md](docs/API.md); the same is available interactively at `/docs` (Swagger) and as a
Postman collection in [docs/postman_collection.json](docs/postman_collection.json).

## Web console

Open **https://ai-support-agent-5gzj.onrender.com/** (live demo), or **http://localhost:3000**
when running locally. The console is served by the API itself and uses the same
REST API as any other client. Choose an organization at the top (the seed creates **Acme
Gadgets** and **Evergreen Outfitters**), then:

| Page | What you can do |
| --- | --- |
| Chat | Chat as a customer with streaming replies; see the tools the agent used, the sources it cited and escalations |
| Customers | Add customers and their orders, then "Chat as" a customer |
| Knowledge base | Create knowledge bases, upload PDF/TXT, follow processing status, view a document's chunks or original file, delete or reindex, test retrieval |
| Tickets | See and update the tickets and escalations the agent created |
| Settings | See the platform persona and the full system prompt, edit the organization persona (versioned), see token usage, create a new organization |

## Project structure

The code is organized by feature: each feature folder owns its routes, controller,
service, repository, Zod schemas, types and tests.

```
src/
  app.ts                Express app setup (middleware, routes, error handling)
  server.ts             API entry point
  worker.ts             Background worker entry point (document ingestion)
  config/               Validated environment configuration
  shared/               Database (schema, migrations), LLM client, queue, storage,
                        middleware, errors, logger
  features/
    organizations/      Organizations, API keys, versioned system prompts
    knowledge-bases/    Knowledge bases
    documents/          Upload, status, view, delete, reindex
    ingestion/          Extract -> chunk -> embed -> store (BullMQ processor)
    retrieval/          Semantic search with pgvector
    customers/          Customers and orders (mock shop data)
    tickets/            Support tickets and escalations
    tools/              Tool registry and execution
    agent/              Prompts, agent loop, guardrails
    conversations/      Chat API and conversation memory
    usage/              Token usage reports
  docs/                 OpenAPI documentation
web/                    Web console
scripts/                Seed, retrieval evaluation, Postman generator
sample-data/            Sample knowledge base documents
test/                   Test helpers
docs/                   API reference, Postman collection
```
