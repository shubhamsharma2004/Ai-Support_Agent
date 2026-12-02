import type { RequestHandler } from 'express';
import type { z } from 'zod';
import { ValidationError, formatZodIssues, type FieldIssue } from '../errors/index.js';

export interface RequestSchemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

const LOCATIONS = ['params', 'query', 'body'] as const;

/**
 * Validates params/query/body against Zod schemas before the controller runs.
 * On success the parsed values (with coercions and defaults applied) replace the
 * raw ones, so controllers only ever see trusted, typed input.
 * All locations are checked so the client gets every problem in one response.
 */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const issues: FieldIssue[] = [];

    for (const location of LOCATIONS) {
      const schema = schemas[location];
      if (!schema) continue;

      const result = schema.safeParse(req[location]);
      if (!result.success) {
        issues.push(...formatZodIssues(result.error.issues, location));
        continue;
      }
      // Express 5 exposes req.query as a getter, so plain assignment is ignored.
      // Redefining the property works for all three locations.
      Object.defineProperty(req, location, {
        value: result.data,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }

    if (issues.length > 0) {
      next(new ValidationError('Request validation failed', issues));
      return;
    }
    next();
  };
}
