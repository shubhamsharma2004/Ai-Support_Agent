import { readdir, readFile } from 'node:fs/promises';
import { env } from '../src/config/env.js';
import { documentsService } from '../src/features/documents/documents.service.js';
import { closeDb, db } from '../src/shared/db/client.js';
import { closeIngestionQueue } from '../src/shared/queue/ingestion-queue.js';
import { fileStorage } from '../src/shared/storage/file-storage.js';
import { organizationStoragePrefix } from '../src/shared/storage/storage-keys.js';
import { seedDemoData, type SeededOrg } from './seed-demo-data.js';

// Usage: npm run db:seed (after npm run db:migrate). Start Redis and the worker
// (npm run dev:worker) so the sample documents get ingested.

const SAMPLE_DATA_DIR = new URL('../sample-data/', import.meta.url);

// The demo API keys are public (they are in the source code), so never seed them into production.
if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data when NODE_ENV=production');
  process.exit(1);
}

/** Uploads sample-data/<org-slug>/* through the normal upload path (validation, storage, queue). */
async function uploadSampleDocuments(org: SeededOrg): Promise<string[]> {
  const folder = new URL(`${org.slug}/`, SAMPLE_DATA_DIR);
  const filenames = (await readdir(folder)).sort();
  const results: string[] = [];
  for (const filename of filenames) {
    try {
      const buffer = await readFile(new URL(filename, folder));
      await documentsService.upload(org.orgId, org.knowledgeBaseId, { originalName: filename, buffer });
      results.push(`${filename} (queued)`);
    } catch (err) {
      results.push(`${filename} (NOT queued: ${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return results;
}

try {
  const { orgs, removedOrgIds } = await seedDemoData(db);
  // The previous demo orgs' rows are gone; remove their uploaded files too.
  await Promise.all(removedOrgIds.map((id) => fileStorage.deletePrefix(organizationStoragePrefix(id))));

  console.log('Seeded demo organizations:\n');
  for (const org of orgs) {
    const documents = await uploadSampleDocuments(org);
    console.log(`  ${org.name} (${org.slug})`);
    console.log(`    org id:            ${org.orgId}`);
    console.log(`    x-api-key:         ${org.apiKey}`);
    console.log(`    knowledge base id: ${org.knowledgeBaseId}`);
    console.log(`    customers/orders:  ${org.customers}/${org.orders}`);
    console.log(`    documents:         ${documents.join(', ')}\n`);
  }
  console.log('Documents are ingested by the worker: npm run dev:worker');
} catch (err) {
  console.error('Seeding failed:', err);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([closeIngestionQueue(), closeDb()]);
}
