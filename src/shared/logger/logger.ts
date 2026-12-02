import { pino } from 'pino';
import { env } from '../../config/env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'support-agent' },
  // Defence in depth: even if a header or key object is logged by mistake, mask it.
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      '*.apiKey',
      '*.api_key',
    ],
    censor: '[redacted]',
  },
  // Human-readable logs locally, structured JSON everywhere else (for log aggregation).
  transport:
    env.NODE_ENV === 'development'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss' } }
      : undefined,
});

export type Logger = typeof logger;
