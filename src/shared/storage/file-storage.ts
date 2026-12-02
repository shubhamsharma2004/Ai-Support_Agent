import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';

/**
 * Where uploaded files live. Keys are relative paths like "<orgId>/<kbId>/<documentId>.pdf".
 * Local disk for this project; an S3 implementation would only need these four methods.
 */
export interface FileStorage {
  save(key: string, data: Buffer): Promise<void>;
  read(key: string): Promise<Buffer>;
  /** Deleting a missing file is not an error, so deletes are safe to retry. */
  delete(key: string): Promise<void>;
  /** Deletes every file whose key starts with the prefix (e.g. a whole knowledge base). */
  deletePrefix(prefix: string): Promise<void>;
}

export class LocalFileStorage implements FileStorage {
  private readonly root: string;

  constructor(baseDir: string) {
    this.root = path.resolve(baseDir);
  }

  async save(key: string, data: Buffer): Promise<void> {
    const fullPath = this.resolve(key);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, data);
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    // Prefixes always end at a folder boundary ("<orgId>/<kbId>/"), so this is a folder.
    await rm(this.resolve(prefix), { recursive: true, force: true });
  }

  /** Keys are built by our code, but a resolved path must still never escape the root. */
  private resolve(key: string): string {
    const fullPath = path.resolve(this.root, key);
    if (!fullPath.startsWith(this.root + path.sep)) {
      throw new Error(`Storage key escapes the storage root: ${key}`);
    }
    return fullPath;
  }
}

export const fileStorage: FileStorage = new LocalFileStorage(env.UPLOAD_DIR);
