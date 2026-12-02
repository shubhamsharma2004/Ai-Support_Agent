// Schema index: every table definition is re-exported from here so that the
// Drizzle client (typed relational queries) and drizzle-kit (migrations) see one schema.
// Tables live in shared/db (not inside features) because several features read the
// same tables; ownership is enforced one level up: only a feature's repository queries
// the tables that feature owns.
export * from './tables/organizations.js';
export * from './tables/knowledge.js';
export * from './tables/commerce.js';
export * from './tables/support.js';
