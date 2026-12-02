import type { Request, Response } from 'express';
import { healthService } from './health.service.js';

export const healthController = {
  /** Liveness: the process is up and the event loop responds. Never touches dependencies,
   *  so a DB outage doesn't make an orchestrator restart healthy API pods. */
  liveness(_req: Request, res: Response) {
    res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  },

  async readiness(_req: Request, res: Response) {
    const report = await healthService.readiness();
    res.status(report.status === 'ok' ? 200 : 503).json(report);
  },
};
