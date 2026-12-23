import { Router } from 'express';
import { matchStore } from '../services/matchStore.ts';
import { wsHub } from '../services/wsHub.ts';
import { ballSimulator } from '../simulator/ballSimulator.ts';

export const healthRouter = Router();

/**
 * GET /api/health
 * Minimal liveness contract returning exact `{ "status": "ok" }`.
 */
healthRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

/**
 * GET /api/health/details
 * Extended diagnostics moved off `/api/health` for uptime and simulator inspection.
 */
healthRouter.get('/health/details', (_req, res) => {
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
