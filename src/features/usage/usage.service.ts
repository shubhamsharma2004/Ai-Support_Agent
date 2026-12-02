import { usageRepository as repo } from './usage.repository.js';
import type { UsageQuery } from './usage.schema.js';
import type { UsageReportDto } from './usage.types.js';

const DEFAULT_DAYS = 30;

export const usageService = {
  /** Token usage of the org's LLM calls: totals, per model and per day. */
  async report(orgId: string, query: UsageQuery): Promise<UsageReportDto> {
    const to = query.to ?? new Date();
    const from = query.from ?? new Date(to.getTime() - DEFAULT_DAYS * 24 * 60 * 60 * 1000);
    const [totals, byModel, byDay] = await Promise.all([
      repo.totals(orgId, from, to),
      repo.byModel(orgId, from, to),
      repo.byDay(orgId, from, to),
    ]);
    return { from, to, totals, byModel, byDay };
  },
};
