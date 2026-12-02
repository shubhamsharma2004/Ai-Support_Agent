import type { Request, Response } from 'express';
import { requireTenant } from '../../shared/middleware/index.js';
import { organizationsService } from '../organizations/organizations.service.js';
import { AGENT_RULES_VERSION, PLATFORM_PERSONA, buildSystemPrompt } from './agent.prompts.js';

// Placeholder used in the preview instead of a real customer's details.
const EXAMPLE_CUSTOMER = { id: 'example', name: 'Example Customer', email: 'customer@example.com' };

export const agentController = {
  /**
   * The exact system prompt the LLM receives for this organization (with a placeholder
   * customer), plus its parts: useful to check how the platform persona and the
   * organization's persona combine, and which versions are in use.
   */
  async systemPromptPreview(req: Request, res: Response) {
    const { orgId } = requireTenant(req);
    const [organization, prompt] = await Promise.all([
      organizationsService.getById(orgId),
      organizationsService.getActivePrompt(orgId),
    ]);
    res.json({
      rulesVersion: AGENT_RULES_VERSION,
      organizationPromptVersion: prompt.version,
      platformPersona: PLATFORM_PERSONA,
      organizationPersona: prompt.content,
      systemPrompt: buildSystemPrompt({
        orgName: organization.name,
        orgPrompt: prompt.content,
        customer: EXAMPLE_CUSTOMER,
      }),
    });
  },
};
