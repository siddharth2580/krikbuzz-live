import { Router } from 'express';
import { matchStore } from '../services/matchStore.ts';
import { wsHub } from '../services/wsHub.ts';
import { ballSimulator } from '../simulator/ballSimulator.ts';

/**
 * GET /health
 * Basic liveness check used by hosting platforms, uptime monitors, and quick local checks.
 */
export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'krikbuzz-live-api',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    matchesActive: matchStore.getMatchCount(),
    wsClientsConnected: wsHub.getClientCount(),
    simulator: ballSimulator.getStatus(),
  });
});
