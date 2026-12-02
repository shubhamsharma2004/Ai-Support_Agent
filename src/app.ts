import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { createDocsRouter } from './docs/docs.routes.js';
import { agentRouter } from './features/agent/agent.routes.js';
import { createConversationsRouter } from './features/conversations/conversations.routes.js';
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
import { usageRouter } from './features/usage/usage.routes.js';
import {
  errorHandler,
  httpLogger,
  notFoundHandler,
  rateLimit,
  redisRateLimitStore,
  requestId,
  requireAdmin,
  requireTenant,
  resolveTenant,
  type RateLimitStore,
} from './shared/middleware/index.js';
import { redis } from './shared/redis/redis.js';

// web/ sits next to src/ (and next to dist/ after a build), so this path works in both.
const WEB_DIR = fileURLToPath(new URL('../web', import.meta.url));

export interface AppOptions {
  /** Where rate-limit counters live. Redis by default; tests pass an in-memory store. */
  rateLimitStore?: RateLimitStore;
}

/**
 * Builds the Express app without starting a server, so tests can drive it
 * in-process with Supertest and server.ts stays a thin entry point.
 */
export function createApp(options: AppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');
  // Behind a hosting platform's load balancer: trust its X-Forwarded-* headers (one hop),
  // so request logs show the real client address and protocol.
  app.set('trust proxy', 1);

  // Order matters: request id first so every later log line and error carries it.
  app.use(requestId);
  app.use(httpLogger);
  app.use(
    helmet({
      // upgrade-insecure-requests would make the Swagger UI at http://localhost try https.
      contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
    }),
  );
  app.use(cors());
  // Small JSON limit: chat messages are short; file uploads use multipart, not JSON.
  app.use(express.json({ limit: '1mb' }));

  // Infra endpoints stay unversioned; business APIs live under /api/v1.
  app.use(healthRouter);
  app.use('/docs', createDocsRouter());
  // The demo web console (plain HTML/JS, no build step). It only serves files from web/,
  // so it can't shadow any API route.
  app.use(express.static(WEB_DIR));

  // This file is the composition root: the only place where shared middleware is
  // connected to feature services and infrastructure.
  const tenant = resolveTenant(organizationsService.authenticate);
  const rateLimitStore = options.rateLimitStore ?? redisRateLimitStore(redis);
  const chatRateLimiters = [
    // Per conversation: stops one chat window from flooding the LLM.
    rateLimit({
      store: rateLimitStore,
      name: 'chat-conversation',
      limit: env.CHAT_RATE_LIMIT_PER_CONVERSATION,
      windowSeconds: 60,
      key: (req) => `${requireTenant(req).orgId}:${String(req.params.conversationId)}`,
    }),
    // Per organization: one tenant can't use up the shared LLM quota for everyone.
    rateLimit({
      store: rateLimitStore,
      name: 'chat-org',
      limit: env.CHAT_RATE_LIMIT_PER_ORG,
      windowSeconds: 60,
      key: (req) => requireTenant(req).orgId,
    }),
  ];

  app.use('/api/v1/admin/organizations', requireAdmin, organizationsAdminRouter);
  app.use('/api/v1/organization', tenant, currentOrganizationRouter);
  // Mounted before the knowledge-bases router so a documents request resolves the
  // tenant once and isn't first offered to the (non-matching) KB routes.
  app.use('/api/v1/knowledge-bases/:kbId/documents', tenant, documentsRouter);
  app.use('/api/v1/knowledge-bases', tenant, knowledgeBasesRouter);
  app.use('/api/v1/retrieval', tenant, retrievalRouter);
  app.use('/api/v1/customers', tenant, customersRouter);
  app.use('/api/v1/conversations', tenant, createConversationsRouter(chatRateLimiters));
  app.use('/api/v1/tickets', tenant, ticketsRouter);
  app.use('/api/v1/tools', tenant, toolsRouter);
  app.use('/api/v1/agent', tenant, agentRouter);
  app.use('/api/v1/usage', tenant, usageRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
