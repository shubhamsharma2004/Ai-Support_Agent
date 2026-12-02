import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalFileStorage } from '../file-storage.js';

describe('LocalFileStorage', () => {
  let root: string;
  let storage: LocalFileStorage;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'storage-test-'));
    storage = new LocalFileStorage(root);
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it('saves, reads and deletes files in nested folders', async () => {
    await storage.save('org/kb/doc.txt', Buffer.from('hello'));
    expect((await storage.read('org/kb/doc.txt')).toString()).toBe('hello');

    await storage.delete('org/kb/doc.txt');
    await expect(storage.read('org/kb/doc.txt')).rejects.toThrow();
    // Deleting again is fine (idempotent).
    await expect(storage.delete('org/kb/doc.txt')).resolves.toBeUndefined();
  });

  it('deletes everything under a prefix and nothing else', async () => {
    await storage.save('org/kb-1/a.txt', Buffer.from('a'));
    await storage.save('org/kb-1/b.txt', Buffer.from('b'));
    await storage.save('org/kb-2/c.txt', Buffer.from('c'));

    await storage.deletePrefix('org/kb-1/');

    await expect(storage.read('org/kb-1/a.txt')).rejects.toThrow();
    expect((await storage.read('org/kb-2/c.txt')).toString()).toBe('c');
  });

  it('refuses keys that would escape the storage root', async () => {
    await expect(storage.save('../escape.txt', Buffer.from('x'))).rejects.toThrow(/escapes/);
    await expect(storage.read('org/../../etc/passwd')).rejects.toThrow(/escapes/);
    await expect(storage.deletePrefix('')).rejects.toThrow(/escapes/);
  });
});
