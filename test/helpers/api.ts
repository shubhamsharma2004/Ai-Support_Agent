import type { Express } from 'express';
import request from 'supertest';

// Same value as ADMIN_API_KEY in vitest.config.ts.
export const TEST_ADMIN_KEY = 'test-admin-key-0123456789abcdef';

export interface TestOrg {
  id: string;
  slug: string;
  apiKey: string;
}

/** Creates a tenant through the real admin API and returns its id and API key. */
export async function createOrg(app: Express, name: string): Promise<TestOrg> {
  const res = await request(app)
    .post('/api/v1/admin/organizations')
    .set('x-admin-key', TEST_ADMIN_KEY)
    .send({ name });
  if (res.status !== 201) {
    throw new Error(`createOrg failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { id: res.body.organization.id, slug: res.body.organization.slug, apiKey: res.body.apiKey };
}
