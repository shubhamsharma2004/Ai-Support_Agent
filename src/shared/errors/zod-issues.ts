import type { z } from 'zod';

export interface FieldIssue {
  location?: 'body' | 'query' | 'params';
  path: string;
  message: string;
}

/** Flattens Zod issues into a small, client-friendly shape: `{ path: "items.0.qty", message }`. */
export function formatZodIssues(
  issues: readonly z.core.$ZodIssue[],
  location?: FieldIssue['location'],
): FieldIssue[] {
  return issues.map((issue) => ({
    ...(location ? { location } : {}),
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}
