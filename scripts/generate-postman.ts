import { writeFile } from 'node:fs/promises';
import { buildPostmanCollection } from './postman.js';

// Usage: npm run docs:postman  (re-run after changing src/docs/api-catalog.ts)
const target = new URL('../docs/postman_collection.json', import.meta.url);
await writeFile(target, `${JSON.stringify(buildPostmanCollection(), null, 2)}\n`);
console.log('Wrote docs/postman_collection.json');
