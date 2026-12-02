import { pinoHttp } from 'pino-http';
import { logger } from '../logger/logger.js';

/**
 * Logs one line per request and exposes `req.log`, a child logger already bound
 * to the request id. Must run after `requestId`.
 */
export const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.id,
  // Health probes hit every few seconds; logging them would drown real traffic.
  autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  // Log only what is useful. Default serializers dump all headers, which
  // would include API keys.
  serializers: {
    req: (req: { id: unknown; method: string; url: string }) => ({
      id: req.id,
      method: req.method,
      url: req.url,
    }),
    res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
  },
});
