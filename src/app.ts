import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { customersRouter } from './features/customers/customers.routes.js';
import { documentsRouter } from './features/documents/documents.routes.js';
import { healthRouter } from './features/health/health.routes.js';
import { knowledgeBasesRouter } from './features/knowledge-bases/knowledge-bases.routes.js';
import {
  currentOrganizationRouter,
  organizationsAdminRouter,
} from './features/organizations/organizations.routes.js';
import { organizationsService } from './features/organizations/organizations.service.js';
import { retrievalRouter } from './features/retrieval/retrieval.routes.js';
import { ticketsRouter } from './features/tickets/tickets.routes.js';
import { toolsRouter } from './features/tools/tools.routes.js';
import {
  errorHandler,
  httpLogger,
  notFoundHandler,
  requestId,
  requireAdmin,
  resolveTenant,
} from './shared/middleware/index.js';

/**
 * Builds the Express app without starting a server, so tests can drive it
 * in-process with Supertest and server.ts stays a thin entry point.
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');

  // Order matters: request id first so every later log line and error carries it.
  app.use(requestId);
  app.use(httpLogger);
  app.use(helmet());
  app.use(cors());
  // Small JSON limit: chat messages are short; file uploads use multipart, not JSON.
  app.use(express.json({ limit: '1mb' }));

  // Infra endpoints stay unversioned; business APIs live under /api/v1.
  app.use(healthRouter);

  // This file is the composition root: the only place where shared middleware is
  // connected to feature services.
  const tenant = resolveTenant(organizationsService.authenticate);

  app.use('/api/v1/admin/organizations', requireAdmin, organizationsAdminRouter);
  app.use('/api/v1/organization', tenant, currentOrganizationRouter);
  // Mounted before the knowledge-bases router so a documents request resolves the
  // tenant once and isn't first offered to the (non-matching) KB routes.
  app.use('/api/v1/knowledge-bases/:kbId/documents', tenant, documentsRouter);
  app.use('/api/v1/knowledge-bases', tenant, knowledgeBasesRouter);
  app.use('/api/v1/retrieval', tenant, retrievalRouter);
  app.use('/api/v1/customers', tenant, customersRouter);
  app.use('/api/v1/tickets', tenant, ticketsRouter);
  app.use('/api/v1/tools', tenant, toolsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
