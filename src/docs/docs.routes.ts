import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiDocument } from './openapi.js';

/** Interactive API docs at /docs and the raw OpenAPI document at /docs/openapi.json. */
export function createDocsRouter() {
  const document = buildOpenApiDocument();
  const router = Router();
  router.get('/openapi.json', (_req, res) => {
    res.json(document);
  });
  router.use(
    '/',
    swaggerUi.serve,
    // Same favicon as the web console (served from web/), so both tabs are recognisable.
    swaggerUi.setup(document, { customSiteTitle: 'Support Agent API', customfavIcon: '/favicon.svg' }),
  );
  return router;
}
