import { isUniqueViolation } from '../../shared/db/errors.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { logger } from '../../shared/logger/logger.js';
import { fileStorage } from '../../shared/storage/file-storage.js';
import { knowledgeBaseStoragePrefix } from '../../shared/storage/storage-keys.js';
import type {
  CreateKnowledgeBaseInput,
  UpdateKnowledgeBaseInput,
} from './knowledge-bases.schema.js';
import type { KnowledgeBaseDto, KnowledgeBaseRow } from './knowledge-bases.types.js';
import { knowledgeBasesRepository as repo } from './knowledge-bases.repository.js';

const NAME_UNIQUE = 'knowledge_bases_org_name_unique';

function toDto(row: KnowledgeBaseRow): KnowledgeBaseDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function nameTaken(name: string | undefined): ConflictError {
  return new ConflictError(`A knowledge base named "${name}" already exists`, { field: 'name' });
}

// "Not found" is also the answer for another tenant's id: replying 403 instead would
// confirm that the id exists.
const notFound = () => new NotFoundError('Knowledge base not found');

export const knowledgeBasesService = {
  async create(orgId: string, input: CreateKnowledgeBaseInput): Promise<KnowledgeBaseDto> {
    try {
      return toDto(await repo.insert(orgId, input));
    } catch (err) {
      if (isUniqueViolation(err, NAME_UNIQUE)) throw nameTaken(input.name);
      throw err;
    }
  },

  async list(orgId: string): Promise<KnowledgeBaseDto[]> {
    const rows = await repo.list(orgId);
    return rows.map(toDto);
  },

  async get(orgId: string, kbId: string): Promise<KnowledgeBaseDto> {
    const row = await repo.findById(orgId, kbId);
    if (!row) throw notFound();
    return toDto(row);
  },

  async update(
    orgId: string,
    kbId: string,
    changes: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseDto> {
    try {
      const row = await repo.update(orgId, kbId, changes);
      if (!row) throw notFound();
      return toDto(row);
    } catch (err) {
      if (isUniqueViolation(err, NAME_UNIQUE)) throw nameTaken(changes.name);
      throw err;
    }
  },

  /**
   * Deleting a knowledge base cascades to its documents and chunks in the database; the
   * uploaded files are removed afterwards. Queued jobs for those documents find nothing
   * to process and stop.
   */
  async delete(orgId: string, kbId: string): Promise<void> {
    const deleted = await repo.delete(orgId, kbId);
    if (!deleted) throw notFound();
    await fileStorage
      .deletePrefix(knowledgeBaseStoragePrefix(orgId, kbId))
      .catch((err: unknown) => logger.warn({ err, kbId }, 'could not delete knowledge base files'));
  },
};
