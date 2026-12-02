import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import {
  AppError,
  BadRequestError,
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
  formatZodIssues,
} from '../errors/index.js';

export interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/** Catch-all for unmatched routes; placed after every router. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
};

/**
 * Single place where errors become HTTP responses. Express 5 forwards rejected
 * promises from async handlers here automatically, so controllers just throw.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  const appError = toAppError(err);

  if (appError.statusCode >= 500) {
    // Log the original error (with stack); the client only sees a safe message.
    req.log.error({ err }, 'request failed');
  } else {
    req.log.warn({ code: appError.code, message: appError.message }, 'request rejected');
  }

  // If a response is already streaming (e.g. SSE), we can't send JSON anymore;
  // delegating to Express makes it close the connection.
  if (res.headersSent) {
    next(err);
    return;
  }

  const body: ErrorResponseBody = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details === undefined ? {} : { details: appError.details }),
      requestId: typeof req.id === 'string' ? req.id : undefined,
    },
  };
  res.status(appError.statusCode).json(body);
};

interface HttpLikeError {
  status: number;
  type?: string;
  expose?: boolean;
  message: string;
}

// body-parser / http-errors attach `status` and `type` (e.g. 'entity.parse.failed').
function isHttpLikeError(err: unknown): err is HttpLikeError {
  return (
    err instanceof Error &&
    typeof (err as Partial<HttpLikeError>).status === 'number'
  );
}

/** Maps any thrown value to the AppError that would be sent to the client. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  if (err instanceof ZodError) {
    return new ValidationError('Validation failed', formatZodIssues(err.issues));
  }

  if (isHttpLikeError(err) && err.status >= 400 && err.status < 500) {
    if (err.type === 'entity.parse.failed') return new BadRequestError('Malformed JSON body');
    if (err.type === 'entity.too.large') return new PayloadTooLargeError('Request body too large');
    return new AppError(err.expose ? err.message : 'Bad request', err.status, 'BAD_REQUEST');
  }

  // Unknown error = a bug. Never leak its message or stack to the client.
  return new AppError('Internal server error');
}
