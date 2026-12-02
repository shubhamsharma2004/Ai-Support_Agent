import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { API_CATALOG } from '../../src/docs/api-catalog.js';
import { buildPostmanCollection } from '../postman.js';

describe('Postman collection', () => {
  it('covers every endpoint in the catalog', () => {
    const collection = buildPostmanCollection();
    const count = collection.item.reduce((sum, folder) => sum + folder.item.length, 0);
    expect(count).toBe(API_CATALOG.length);
  });

  it('the committed docs/postman_collection.json is up to date (run npm run docs:postman)', async () => {
    const committed = JSON.parse(
      await readFile(new URL('../../docs/postman_collection.json', import.meta.url), 'utf8'),
    );
    expect(committed).toEqual(buildPostmanCollection());
  });
});
