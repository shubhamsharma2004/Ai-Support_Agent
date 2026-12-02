import { Router } from 'express';
import { validate } from '../../shared/middleware/index.js';
import { organizationsController as controller } from './organizations.controller.js';
import {
  createOrganizationBody,
  promptVersionParams,
  updateSystemPromptBody,
} from './organizations.schema.js';

/** Mounted under /api/v1/admin/organizations behind the admin key. */
export const organizationsAdminRouter = Router();

organizationsAdminRouter.post('/', validate({ body: createOrganizationBody }), controller.create);
organizationsAdminRouter.get('/', controller.list);

/** Mounted under /api/v1/organization behind the tenant API key ("my organization"). */
export const currentOrganizationRouter = Router();

currentOrganizationRouter.get('/', controller.getCurrent);
currentOrganizationRouter.get('/system-prompt', controller.getSystemPrompt);
currentOrganizationRouter.put(
  '/system-prompt',
  validate({ body: updateSystemPromptBody }),
  controller.updateSystemPrompt,
);
currentOrganizationRouter.get('/system-prompt/versions', controller.listSystemPromptVersions);
currentOrganizationRouter.post(
  '/system-prompt/versions/:version/activate',
  validate({ params: promptVersionParams }),
  controller.activateSystemPromptVersion,
);
