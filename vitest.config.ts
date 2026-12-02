import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', 'web/**/*.test.ts'],
    restoreMocks: true,
    // Deterministic, offline test env: these override anything in a local .env,
    // and the LLM is always mocked so tests never spend API quota.
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://support:support@localhost:5432/support_agent_test',
      REDIS_URL: 'redis://localhost:6379/1',
      ADMIN_API_KEY: 'test-admin-key-0123456789abcdef',
      LLM_BASE_URL: 'http://llm.test/v1',
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'test-model',
      FALLBACK_LLM_BASE_URL: '',
      FALLBACK_LLM_API_KEY: '',
      FALLBACK_LLM_MODEL: '',
      EMBEDDING_PROVIDER: 'gemini',
      EMBEDDING_BASE_URL: 'http://embeddings.test/v1',
      EMBEDDING_API_KEY: 'test-key',
      EMBEDDING_MODEL: 'test-embedding-model',
      EMBEDDING_DIM: '768',
    },
  },
});
