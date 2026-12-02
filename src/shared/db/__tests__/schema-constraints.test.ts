import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetTestDb } from '../../../../test/helpers/test-db.js';
import { isUniqueViolation } from '../errors.js';
import {
  documentChunks,
  documents,
  EMBEDDING_DIMENSIONS,
  knowledgeBases,
  organizations,
  promptVersions,
} from '../schema.js';

// These tests check guarantees the database enforces on its own, as a safety net
// under the application code.
const { db } = await createTestDb();

async function insertOrg(slug: string) {
  const [org] = await db
    .insert(organizations)
    .values({ name: slug, slug, apiKeyHash: `hash-${slug}`, apiKeyPrefix: 'sa_' })
    .returning();
  return org!;
}

async function insertKb(orgId: string) {
  const [kb] = await db.insert(knowledgeBases).values({ orgId, name: 'Help Center' }).returning();
  return kb!;
}

// Postgres error code of the failed statement (Drizzle wraps the driver error in `cause`).
async function pgErrorCode(query: Promise<unknown>): Promise<string | undefined> {
  const err = (await query.then(
    () => undefined,
    (e: unknown) => e,
  )) as { code?: string; cause?: { code?: string } } | undefined;
  return err?.cause?.code ?? err?.code;
}

const FOREIGN_KEY_VIOLATION = '23503';

const documentValues =(orgId: string, knowledgeBaseId: string) => ({
  orgId,
  knowledgeBaseId,
  filename: 'faq.txt',
  mimeType: 'text/plain',
  sizeBytes: 10,
  storagePath: 'uploads/faq.txt',
  contentHash: 'abc',
});

describe('database constraints', () => {
  beforeEach(() => resetTestDb(db));

  it("rejects a document whose org differs from its knowledge base's org", async () => {
    const acme = await insertOrg('acme');
    const evergreen = await insertOrg('evergreen');
    const acmeKb = await insertKb(acme.id);

    expect(
      await pgErrorCode(db.insert(documents).values(documentValues(evergreen.id, acmeKb.id))),
    ).toBe(FOREIGN_KEY_VIOLATION);
  });

  it("rejects a chunk whose org differs from its document's org", async () => {
    const acme = await insertOrg('acme');
    const evergreen = await insertOrg('evergreen');
    const kb = await insertKb(acme.id);
    const [doc] = await db.insert(documents).values(documentValues(acme.id, kb.id)).returning();

    const insert = db.insert(documentChunks).values({
      orgId: evergreen.id,
      knowledgeBaseId: kb.id,
      documentId: doc!.id,
      chunkIndex: 0,
      content: 'hello',
      tokenCount: 1,
      embedding: new Array(EMBEDDING_DIMENSIONS).fill(0.1),
    });
    expect(await pgErrorCode(insert)).toBe(FOREIGN_KEY_VIOLATION);
  });

  it('allows only one active prompt version per org', async () => {
    const acme = await insertOrg('acme');
    await db.insert(promptVersions).values({ orgId: acme.id, version: 1, content: 'a', isActive: true });

    const err = await db
      .insert(promptVersions)
      .values({ orgId: acme.id, version: 2, content: 'b', isActive: true })
      .catch((e: unknown) => e);
    expect(isUniqueViolation(err, 'prompt_versions_one_active_per_org')).toBe(true);
  });

  it('rejects the same file twice in one knowledge base', async () => {
    const acme = await insertOrg('acme');
    const kb = await insertKb(acme.id);
    await db.insert(documents).values(documentValues(acme.id, kb.id));

    const err = await db
      .insert(documents)
      .values(documentValues(acme.id, kb.id))
      .catch((e: unknown) => e);
    expect(isUniqueViolation(err, 'documents_kb_content_hash_unique')).toBe(true);
  });

  it('deleting an organization removes all of its data', async () => {
    const acme = await insertOrg('acme');
    const kb = await insertKb(acme.id);
    await db.insert(documents).values(documentValues(acme.id, kb.id));

    await db.delete(organizations);

    expect(await db.select().from(knowledgeBases)).toEqual([]);
    expect(await db.select().from(documents)).toEqual([]);
  });
});
