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
cp .env.example .env        # then fill in LLM_API_KEY, LLM_MODEL, EMBEDDING_MODEL
docker compose up -d        # Postgres (pgvector) on 5432, Redis on 6379
npm run dev                 # API on http://localhost:3000
```

Check it is running:

```bash
curl http://localhost:3000/health         # liveness  -> 200 {"status":"ok"}
curl http://localhost:3000/health/ready   # readiness -> 200 when Postgres and Redis are reachable, else 503
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | API with hot reload (tsx) |
| `npm run build` / `npm start` | Compile to `dist/` and run it |
| `npm run typecheck` | Strict type check, including tests |
| `npm test` | Unit + HTTP tests (no LLM calls, no running infra needed) |
| `npm run db:generate` / `npm run db:migrate` | Drizzle migrations |

## Project layout

I organized the code by feature (vertical slices) rather than by technical layer:

```
src/
  app.ts            Express wiring (middleware, routers, error handler)
  server.ts         HTTP entry point with graceful shutdown
  config/env.ts     Zod-validated environment
  shared/           Cross-cutting infrastructure: db, redis, logger, errors, middleware
  features/<name>/  routes -> controller -> service -> repository, plus Zod schemas, types, tests
```
