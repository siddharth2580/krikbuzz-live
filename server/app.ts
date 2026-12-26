import express, { type NextFunction, type Request, type Response } from 'express';
import { config } from './config.ts';
import { askRouter } from './routes/ask.ts';
import { authRouter } from './routes/auth.ts';
import { chatRouter } from './routes/chat.ts';
import { healthRouter } from './routes/health.ts';
import { matchesRouter } from './routes/matches.ts';
import { predictionsRouter } from './routes/predictions.ts';

/**
 * Builds the Express application with all REST routes mounted strictly under `/api`.
 * Exporting this factory separately from `server/index.ts` lets automated tests mount
 * the exact same app against an isolated temporary SQLite database and ephemeral port.
 */
export function createApiApp(): express.Express {
  const app = express();

  // Trust the first reverse-proxy hop when deployed behind Cloud Run, Nginx, or similar.
  app.set('trust proxy', 1);

  // Basic defensive HTTP headers (avoiding X-Frame-Options so preview iframes work).
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Configure CORS from ALLOWED_ORIGINS (or allow local dev origins when none are set).
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const isExplicitlyAllowed = config.allowedOrigins.includes(origin);
      const isLocalDevOrigin =
        config.nodeEnv !== 'production' &&
        config.allowedOrigins.length === 0 &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

      if (isExplicitlyAllowed || isLocalDevOrigin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      }
    }

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  // Mount every REST route strictly under /api.
  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', matchesRouter);
  app.use('/api', predictionsRouter);
  app.use('/api', chatRouter);
  app.use('/api', askRouter);

  // Return clean JSON 404 for unknown API paths rather than falling through to HTML.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  return app;
}

/**
 * Attaches final 404 and centralized JSON error handlers after frontend middleware.
 */
export function attachFinalErrorHandlers(app: express.Express): void {
  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found.' });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[server] Unhandled error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  });
}
