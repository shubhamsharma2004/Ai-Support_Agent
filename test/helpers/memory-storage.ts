import type { FileStorage } from '../../src/shared/storage/file-storage.js';

/** In-memory FileStorage so tests never touch the real uploads folder. */
export class MemoryFileStorage implements FileStorage {
  readonly files = new Map<string, Buffer>();

  async save(key: string, data: Buffer): Promise<void> {
    this.files.set(key, Buffer.from(data));
  }

  async read(key: string): Promise<Buffer> {
    const data = this.files.get(key);
    if (!data) throw Object.assign(new Error(`ENOENT: ${key}`), { code: 'ENOENT' });
    return data;
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }

  async deletePrefix(prefix: string): Promise<void> {
    for (const key of [...this.files.keys()]) {
      if (key.startsWith(prefix)) this.files.delete(key);
    }
  }

  clear(): void {
    this.files.clear();
  }
}
