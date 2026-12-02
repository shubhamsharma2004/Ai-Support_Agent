import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

// Real environment variables always win over .env (dotenv never overrides),
// so tests and containers can inject their own values.
loadDotenv({ quiet: true });

// .env files produce "" for unset keys; treat that as "not provided" so optional
// values really are optional instead of being empty strings.
const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),

    // Platform-operator secret for /api/v1/admin routes (creating tenants). Long enough
    // that guessing is impractical.
    ADMIN_API_KEY: z.string().min(24, 'ADMIN_API_KEY must be at least 24 characters'),

    // Model names are never hardcoded: they come from the provider consoles via env.
    LLM_BASE_URL: z.url(),
    LLM_API_KEY: z.string().min(1),
    LLM_MODEL: z.string().min(1),

    FALLBACK_LLM_BASE_URL: optionalUrl,
    FALLBACK_LLM_API_KEY: optionalString,
    FALLBACK_LLM_MODEL: optionalString,

    EMBEDDING_PROVIDER: z.enum(['gemini', 'ollama']).default('gemini'),
    EMBEDDING_BASE_URL: z.url(),
    // Optional because Gemini embeddings can reuse LLM_API_KEY and Ollama needs no key.
    EMBEDDING_API_KEY: optionalString,
    EMBEDDING_MODEL: z.string().min(1),
    // Must match the vector(N) column size in the database schema.
    EMBEDDING_DIM: z.coerce.number().int().positive().default(768),
    // Texts per embeddings request. Small batches stay under free-tier request size limits.
    EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(32),
    // Query embeddings are cached in Redis; a week is long since the same text always embeds the same.
    EMBEDDING_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(7 * 24 * 60 * 60),

    // Retrieval: how many chunks to return and the minimum cosine similarity (0..1) a chunk
    // needs to count as relevant. Below the threshold the agent says it doesn't know.
    RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
    // 0.5 measured with gemini-embedding-001 (npm run eval:retrieval): relevant chunks score
    // ~0.54-0.73, unrelated questions ~0.35-0.45. Re-tune when changing the embedding model.
    RETRIEVAL_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.5),

    // Conversation memory: the last N messages are sent raw; once more than
    // SUMMARY_TRIGGER messages are unsummarized, the older ones are folded into a summary.
    MEMORY_WINDOW_MESSAGES: z.coerce.number().int().min(2).max(100).default(12),
    SUMMARY_TRIGGER_MESSAGES: z.coerce.number().int().min(4).max(500).default(24),

    // Chat requests per minute, per conversation and per organization.
    CHAT_RATE_LIMIT_PER_CONVERSATION: z.coerce.number().int().positive().default(10),
    CHAT_RATE_LIMIT_PER_ORG: z.coerce.number().int().positive().default(120),

    // Uploaded files are stored on local disk under this directory.
    UPLOAD_DIR: z.string().min(1).default('./uploads'),
    MAX_UPLOAD_MB: z.coerce.number().positive().max(50).default(10),
    // How many documents one worker process ingests in parallel.
    INGESTION_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    // Run the ingestion worker inside the API process (for single-service hosting).
    RUN_WORKER_IN_API: z.stringbool().default(false),
  })
  .superRefine((env, ctx) => {
    if (env.SUMMARY_TRIGGER_MESSAGES <= env.MEMORY_WINDOW_MESSAGES) {
      ctx.addIssue({
        code: 'custom',
        path: ['SUMMARY_TRIGGER_MESSAGES'],
        message: 'SUMMARY_TRIGGER_MESSAGES must be larger than MEMORY_WINDOW_MESSAGES',
      });
    }
    // A half-configured fallback is a silent misconfiguration; fail at boot instead.
    const fallbackParts = [
      env.FALLBACK_LLM_BASE_URL,
      env.FALLBACK_LLM_API_KEY,
      env.FALLBACK_LLM_MODEL,
    ];
    if (env.FALLBACK_LLM_API_KEY && fallbackParts.some((part) => !part)) {
      ctx.addIssue({
        code: 'custom',
        path: ['FALLBACK_LLM_MODEL'],
        message: 'FALLBACK_LLM_BASE_URL and FALLBACK_LLM_MODEL are required when FALLBACK_LLM_API_KEY is set',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv): Env {
  // Values pasted into a hosting dashboard often carry a stray space or newline, which would
  // make an otherwise correct URL "invalid". Surrounding whitespace is never meaningful here.
  const trimmed = Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]),
  );
  const result = envSchema.safeParse(trimmed);
  if (!result.success) {
    // Fail fast at startup with a readable list, rather than crashing later mid-request.
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const env = parseEnv(process.env);
