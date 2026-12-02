import { and, asc, desc, eq, max } from 'drizzle-orm';
import { db, type DbExecutor } from '../../shared/db/client.js';
import { organizations, promptVersions } from '../../shared/db/schema.js';
import type { OrganizationRow, PromptVersionRow } from './organizations.types.js';

// organizations is the tenant root, so these queries are not org-scoped by design.
// Every prompt_versions query is scoped by orgId.

export const organizationsRepository = {
  async insert(
    values: typeof organizations.$inferInsert,
    executor: DbExecutor = db,
  ): Promise<OrganizationRow> {
    const [row] = await executor.insert(organizations).values(values).returning();
    if (!row) throw new Error('insert into organizations returned no row');
    return row;
  },

  async list(): Promise<OrganizationRow[]> {
    return db.select().from(organizations).orderBy(asc(organizations.createdAt));
  },

  async findById(orgId: string): Promise<OrganizationRow | undefined> {
    const [row] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    return row;
  },

  async findByApiKeyHash(apiKeyHash: string): Promise<OrganizationRow | undefined> {
    const [row] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.apiKeyHash, apiKeyHash));
    return row;
  },

  /**
   * Row lock on the organization for the rest of the transaction. Two concurrent prompt
   * updates for the same org then run one after the other instead of both computing the
   * same "next version" number.
   */
  async lockForUpdate(orgId: string, executor: DbExecutor): Promise<void> {
    await executor
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .for('update');
  },

  async insertPromptVersion(
    values: typeof promptVersions.$inferInsert,
    executor: DbExecutor = db,
  ): Promise<PromptVersionRow> {
    const [row] = await executor.insert(promptVersions).values(values).returning();
    if (!row) throw new Error('insert into prompt_versions returned no row');
    return row;
  },

  async findActivePrompt(orgId: string): Promise<PromptVersionRow | undefined> {
    const [row] = await db
      .select()
      .from(promptVersions)
      .where(and(eq(promptVersions.orgId, orgId), eq(promptVersions.isActive, true)));
    return row;
  },

  async listPromptVersions(orgId: string): Promise<PromptVersionRow[]> {
    return db
      .select()
      .from(promptVersions)
      .where(eq(promptVersions.orgId, orgId))
      .orderBy(desc(promptVersions.version));
  },

  async latestPromptVersionNumber(orgId: string, executor: DbExecutor): Promise<number> {
    const [row] = await executor
      .select({ latest: max(promptVersions.version) })
      .from(promptVersions)
      .where(eq(promptVersions.orgId, orgId));
    return row?.latest ?? 0;
  },

  async deactivatePrompts(orgId: string, executor: DbExecutor): Promise<void> {
    await executor
      .update(promptVersions)
      .set({ isActive: false })
      .where(and(eq(promptVersions.orgId, orgId), eq(promptVersions.isActive, true)));
  },

  async activatePromptVersion(
    orgId: string,
    version: number,
    executor: DbExecutor,
  ): Promise<PromptVersionRow | undefined> {
    const [row] = await executor
      .update(promptVersions)
      .set({ isActive: true })
      .where(and(eq(promptVersions.orgId, orgId), eq(promptVersions.version, version)))
      .returning();
    return row;
  },
};
