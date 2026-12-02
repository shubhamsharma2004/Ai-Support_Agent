import type { organizations, promptVersions } from '../../shared/db/schema.js';

export type OrganizationRow = typeof organizations.$inferSelect;
export type PromptVersionRow = typeof promptVersions.$inferSelect;

/** Public shape of an organization: never includes the API key hash. */
export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  apiKeyPrefix: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatedOrganizationDto {
  organization: OrganizationDto;
  /** Returned exactly once, at creation. Only its hash is stored, so it can't be shown again. */
  apiKey: string;
}

export interface PromptVersionDto {
  version: number;
  content: string;
  isActive: boolean;
  createdAt: Date;
}
