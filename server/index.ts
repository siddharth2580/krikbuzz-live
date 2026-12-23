import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { config } from './config.ts';
import { closeDb } from './db/connection.ts';
import { runMigrations } from './db/migrations.ts';
import { healthRouter } from './routes/health.ts';
import { matchesRouter } from './routes/matches.ts';
import { usersRouter } from './routes/users.ts';
import { wsHub } from './services/wsHub.ts';
import { ballSimulator } from './simulator/ballSimulator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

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

// Mount all REST routes BEFORE the frontend middleware so API paths remain unchanged.
app.use(healthRouter);
app.use(matchesRouter);
app.use(usersRouter);

// Attach the Vite dev server middleware (development) or static dist/ assets (production)
// so the API Tester page renders at "/".
async function attachFrontend(): Promise<void> {
  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: projectRoot,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    return;
  }

  const distDir = path.resolve(projectRoot, 'dist');
  const indexHtml = path.resolve(distDir, 'index.html');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
  }
  app.get(['/', '/api-tester'], (_req, res) => {
    if (fs.existsSync(indexHtml)) {
      res.sendFile(indexHtml);
      return;
    }
    res.status(404).json({ error: 'Frontend build not found.' });
  });
}

await attachFrontend();

// Consistent JSON 404 handler for unknown API routes.
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found.' });
});

// Centralized error handler so unexpected errors return safe JSON responses.
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[server] Unhandled error:', err.message);
  res.status(500).json({ error: 'Internal server error.' });
});

// Initialize SQLite schema migrations before restoring match state or starting the simulator.
runMigrations();

// Create an explicit HTTP server so Express and `ws` share the exact same port.
const server = http.createServer(app);
wsHub.attach(server);
ballSimulator.start();

server.listen(config.port, '0.0.0.0', () => {
  console.log(
    `[server] Krikbuzz Live API listening on http://localhost:${config.port} (${config.nodeEnv})`,
  );
});

// Graceful shutdown ensures intervals and WebSocket clients close cleanly on restart.
function shutdown(signal: string): void {
  console.log(`[server] Received ${signal}, shutting down gracefully...`);
  ballSimulator.stop();
  wsHub.close();
  server.close(() => {
    closeDb();
    process.exit(0);
  });

  // Safety timeout in case a keep-alive socket refuses to close.
  setTimeout(() => {
    closeDb();
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
