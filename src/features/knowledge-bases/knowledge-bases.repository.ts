import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../shared/db/client.js';
import { knowledgeBases } from '../../shared/db/schema.js';
import type { UpdateKnowledgeBaseInput } from './knowledge-bases.schema.js';
import type { KnowledgeBaseRow } from './knowledge-bases.types.js';

// Every query takes orgId and filters on it, including lookups by primary key:
// an id from another tenant simply isn't found.
const scoped = (orgId: string, kbId: string) =>
  and(eq(knowledgeBases.orgId, orgId), eq(knowledgeBases.id, kbId));

export const knowledgeBasesRepository = {
  async insert(
    orgId: string,
    values: { name: string; description?: string | undefined },
  ): Promise<KnowledgeBaseRow> {
    const [row] = await db
      .insert(knowledgeBases)
      .values({ orgId, name: values.name, description: values.description ?? null })
      .returning();
    if (!row) throw new Error('insert into knowledge_bases returned no row');
    return row;
  },

  async list(orgId: string): Promise<KnowledgeBaseRow[]> {
    return db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.orgId, orgId))
      .orderBy(asc(knowledgeBases.createdAt));
  },

  async findById(orgId: string, kbId: string): Promise<KnowledgeBaseRow | undefined> {
    const [row] = await db.select().from(knowledgeBases).where(scoped(orgId, kbId));
    return row;
  },

  async update(
    orgId: string,
    kbId: string,
    changes: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseRow | undefined> {
    const [row] = await db
      .update(knowledgeBases)
      .set({
        ...(changes.name === undefined ? {} : { name: changes.name }),
        ...(changes.description === undefined ? {} : { description: changes.description }),
      })
      .where(scoped(orgId, kbId))
      .returning();
    return row;
  },

  /** Returns false when nothing was deleted (unknown id or another tenant's id). */
  async delete(orgId: string, kbId: string): Promise<boolean> {
    const deleted = await db
      .delete(knowledgeBases)
      .where(scoped(orgId, kbId))
      .returning({ id: knowledgeBases.id });
    return deleted.length > 0;
  },
};
