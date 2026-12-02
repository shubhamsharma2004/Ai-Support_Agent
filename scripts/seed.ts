import { env } from '../src/config/env.js';
import { closeDb, db } from '../src/shared/db/client.js';
import { seedDemoData } from './seed-demo-data.js';

// Usage: npm run db:seed (after npm run db:migrate)

// The demo API keys are public (they are in the README), so never seed them into production.
if (env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data when NODE_ENV=production');
  process.exit(1);
}

try {
  const seeded = await seedDemoData(db);
  console.log('Seeded demo organizations:\n');
  for (const org of seeded) {
    console.log(`  ${org.name} (${org.slug})`);
    console.log(`    org id:            ${org.orgId}`);
    console.log(`    x-api-key:         ${org.apiKey}`);
    console.log(`    knowledge base id: ${org.knowledgeBaseId}`);
    console.log(`    customers/orders:  ${org.customers}/${org.orders}\n`);
  }
} catch (err) {
  console.error('Seeding failed:', err);
  process.exitCode = 1;
} finally {
  await closeDb();
}
