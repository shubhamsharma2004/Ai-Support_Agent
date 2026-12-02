import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

// Accept a caller-supplied id (e.g. from a gateway) only if it is short and safe
// to log; otherwise generate one so a hostile header can't pollute our logs.
const SAFE_ID = /^[\w-]{1,128}$/;

/**
 * Gives every request a correlation id. It is echoed back in the response header,
 * attached to every log line, and included in error bodies so a user-reported
 * error can be traced to the exact log lines.
 */
export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get(REQUEST_ID_HEADER);
  const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
};
