import { Router } from 'express';
import { healthController } from './health.controller.js';

export const healthRouter = Router();

healthRouter.get('/health', healthController.liveness);
healthRouter.get('/health/ready', healthController.readiness);
