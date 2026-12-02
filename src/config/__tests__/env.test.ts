import { describe, expect, it } from 'vitest';
import { parseEnv } from '../env.js';

const validEnv = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  ADMIN_API_KEY: 'admin-key-at-least-24-characters',
  LLM_BASE_URL: 'https://llm.example.com/v1',
  LLM_API_KEY: 'key',
  LLM_MODEL: 'model',
  EMBEDDING_BASE_URL: 'https://llm.example.com/v1',
  EMBEDDING_MODEL: 'embed-model',
};

describe('parseEnv', () => {
  it('applies defaults and coerces numbers', () => {
    const env = parseEnv({ ...validEnv, PORT: '8080' });
    expect(env.PORT).toBe(8080);
    expect(env.NODE_ENV).toBe('development');
    expect(env.EMBEDDING_DIM).toBe(768);
    expect(env.EMBEDDING_PROVIDER).toBe('gemini');
  });

  it('treats empty strings from .env as "not set" for optional values', () => {
    const env = parseEnv({ ...validEnv, FALLBACK_LLM_API_KEY: '', FALLBACK_LLM_BASE_URL: '' });
    expect(env.FALLBACK_LLM_API_KEY).toBeUndefined();
    expect(env.FALLBACK_LLM_BASE_URL).toBeUndefined();
  });

  it('fails fast with a readable message when required values are missing', () => {
    const { LLM_API_KEY: _omit, ...missingKey } = validEnv;
    expect(() => parseEnv(missingKey)).toThrow(/LLM_API_KEY/);
  });

  it('ignores spaces and line breaks around values (e.g. pasted into a hosting dashboard)', () => {
    const env = parseEnv({ ...validEnv, REDIS_URL: '  redis://default:pw@cache.example.com:6379\n' });
    expect(env.REDIS_URL).toBe('redis://default:pw@cache.example.com:6379');
  });

  it('still rejects text that is not a URL', () => {
    expect(() => parseEnv({ ...validEnv, REDIS_URL: 'redis-cli -u redis://default:pw@host:6379' })).toThrow(
      /REDIS_URL/,
    );
  });

  it('rejects a half-configured fallback provider', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        FALLBACK_LLM_BASE_URL: 'https://fallback.example.com/v1',
        FALLBACK_LLM_API_KEY: 'fallback-key',
      }),
    ).toThrow(/FALLBACK_LLM_MODEL/);
  });
});
