import { db } from '../../shared/db/client.js';
import { isUniqueViolation } from '../../shared/db/errors.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import type { TenantContext } from '../../shared/middleware/index.js';
import { randomToken, sha256Hex } from '../../shared/utils/crypto.js';
import type { CreateOrganizationInput } from './organizations.schema.js';
import type {
  CreatedOrganizationDto,
  OrganizationDto,
  OrganizationRow,
  PromptVersionDto,
  PromptVersionRow,
} from './organizations.types.js';
import { organizationsRepository as repo } from './organizations.repository.js';

const API_KEY_PREFIX = 'sa_';

/**
 * Every API request authenticates its key, and that lookup is a database round trip
 * (hundreds of ms when the database is far away). Successful lookups are cached in memory
 * for a short time. Keyed by the key's hash, so raw keys are never held in memory.
 * Failed lookups are not cached, so a newly created key works immediately.
 * Trade-off: after an organization is deleted or re-created (e.g. re-seeding the demo data),
 * its key can resolve to the old id for up to TENANT_CACHE_TTL_MS.
 */
const TENANT_CACHE_TTL_MS = 30_000;
const TENANT_CACHE_MAX_ENTRIES = 1_000;
const tenantCache = new Map<string, { tenant: TenantContext; expiresAt: number }>();

/** For tests: forget all cached key lookups. */
export function clearTenantCache(): void {
  tenantCache.clear();
}

/**
 * The org-specific part of the system prompt (brand name, voice, focus). The agent adds
 * the non-negotiable rules and the platform persona (how every assistant communicates),
 * so a new organization only needs this one line and can refine it later.
 */
export function defaultSystemPrompt(orgName: string): string {
  return `You are the support assistant for ${orgName}. Represent the ${orgName} brand in a friendly, helpful way.`;
}

export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents: "Café" -> "Cafe"
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
  return slug.length >= 2 ? slug : 'org';
}

export function hashApiKey(apiKey: string): string {
  return sha256Hex(apiKey);
}

function toOrganizationDto(row: OrganizationRow): OrganizationDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    apiKeyPrefix: row.apiKeyPrefix,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPromptVersionDto(row: PromptVersionRow): PromptVersionDto {
  return {
    version: row.version,
    content: row.content,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export const organizationsService = {
  async create(input: CreateOrganizationInput): Promise<CreatedOrganizationDto> {
    const slug = input.slug ?? slugify(input.name);
    const apiKey = `${API_KEY_PREFIX}${randomToken()}`;

    try {
      // The org and its first prompt version are created together or not at all.
      const organization = await db.transaction(async (tx) => {
        const org = await repo.insert(
          {
            name: input.name,
            slug,
            apiKeyHash: hashApiKey(apiKey),
            apiKeyPrefix: apiKey.slice(0, API_KEY_PREFIX.length + 6),
          },
          tx,
        );
        await repo.insertPromptVersion(
          {
            orgId: org.id,
            version: 1,
            content: input.systemPrompt ?? defaultSystemPrompt(input.name),
            isActive: true,
          },
          tx,
        );
        return org;
      });
      return { organization: toOrganizationDto(organization), apiKey };
    } catch (err) {
      if (isUniqueViolation(err, 'organizations_slug_unique')) {
        throw new ConflictError(`Slug "${slug}" is already taken`, { field: 'slug' });
      }
      throw err;
    }
  },

  async list(): Promise<OrganizationDto[]> {
    const rows = await repo.list();
    return rows.map(toOrganizationDto);
  },

  async getById(orgId: string): Promise<OrganizationDto> {
    const row = await repo.findById(orgId);
    if (!row) throw new NotFoundError('Organization not found');
    return toOrganizationDto(row);
  },

  /** Used by the tenant middleware. Keys are compared by hash, never stored in plain text. */
  async authenticate(apiKey: string): Promise<TenantContext | null> {
    const keyHash = hashApiKey(apiKey);
    const cached = tenantCache.get(keyHash);
    if (cached && cached.expiresAt > Date.now()) return cached.tenant;

    const row = await repo.findByApiKeyHash(keyHash);
    if (!row) return null;
    const tenant = { orgId: row.id, orgSlug: row.slug };
    if (tenantCache.size >= TENANT_CACHE_MAX_ENTRIES) {
      // Maps iterate in insertion order: drop the oldest entry.
      tenantCache.delete(tenantCache.keys().next().value!);
    }
    tenantCache.set(keyHash, { tenant, expiresAt: Date.now() + TENANT_CACHE_TTL_MS });
    return tenant;
  },

  async getActivePrompt(orgId: string): Promise<PromptVersionDto> {
    const row = await repo.findActivePrompt(orgId);
    // Every org gets version 1 at creation, so this only happens if data was edited by hand.
    if (!row) throw new NotFoundError('No active system prompt for this organization');
    return toPromptVersionDto(row);
  },

  async listPromptVersions(orgId: string): Promise<PromptVersionDto[]> {
    const rows = await repo.listPromptVersions(orgId);
    return rows.map(toPromptVersionDto);
  },

  /** Saves a new prompt version and makes it the active one. Old versions are kept. */
  async updateSystemPrompt(orgId: string, content: string): Promise<PromptVersionDto> {
    const row = await db.transaction(async (tx) => {
      await repo.lockForUpdate(orgId, tx);
      const nextVersion = (await repo.latestPromptVersionNumber(orgId, tx)) + 1;
      // Deactivate first: the partial unique index allows only one active row per org.
      await repo.deactivatePrompts(orgId, tx);
      return repo.insertPromptVersion({ orgId, version: nextVersion, content, isActive: true }, tx);
    });
    return toPromptVersionDto(row);
  },

  /** Rollback: re-activate an earlier version without creating a new one. */
  async activatePromptVersion(orgId: string, version: number): Promise<PromptVersionDto> {
    const row = await db.transaction(async (tx) => {
      await repo.lockForUpdate(orgId, tx);
      await repo.deactivatePrompts(orgId, tx);
      const activated = await repo.activatePromptVersion(orgId, version, tx);
      // Throwing inside the transaction rolls back the deactivation above.
      if (!activated) throw new NotFoundError(`Prompt version ${version} not found`);
      return activated;
    });
    return toPromptVersionDto(row);
  },
};
