import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { attachFinalErrorHandlers, createApiApp } from './app.ts';
import { config } from './config.ts';
import { assertDatabaseUrl, closeDb } from './db/connection.ts';
import { runMigrations } from './db/migrations.ts';
import { seedAdminUser } from './db/seedAdmin.ts';
import { logCommentaryStartupConfig } from './services/commentaryService.ts';
import { wsHub } from './services/wsHub.ts';
import { ballSimulator } from './simulator/ballSimulator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const app = createApiApp();

// Attach the Vite dev server middleware (development) or static dist/ assets (production).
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
  app.get(['/', '/api-tester', '/about', '/terms', '/privacy', '/login', '/signup'], (_req, res) => {
    if (fs.existsSync(indexHtml)) {
      res.sendFile(indexHtml);
      return;
    }
    res.status(404).json({ error: 'Frontend build not found.' });
  });
}

// Fail fast at startup if DATABASE_URL is missing (never logs the URL or password).
assertDatabaseUrl();
// Log once whether GEMINI_API_KEY and GEMINI_MODEL are configured (never logs the key).
logCommentaryStartupConfig();

await attachFrontend();
attachFinalErrorHandlers(app);

// Run PostgreSQL migrations and optionally seed the admin user before accepting requests.
await runMigrations();
await seedAdminUser();

// Create an explicit HTTP server so Express and `ws` share the exact same port.
const server = http.createServer(app);
wsHub.attach(server);
await ballSimulator.start();

server.listen(config.port, '0.0.0.0', () => {
  console.log(
    `[server] Krikbuzz Live API listening on http://localhost:${config.port} (${config.nodeEnv})`,
  );
});

// Graceful shutdown ensures intervals, WebSocket clients, and the PostgreSQL pool close cleanly.
function shutdown(signal: string): void {
  console.log(`[server] Received ${signal}, shutting down gracefully...`);
  ballSimulator.stop();
  wsHub.close();
  server.close(() => {
    void closeDb().finally(() => process.exit(0));
  });

  // Safety timeout in case a keep-alive socket refuses to close.
  setTimeout(() => {
    void closeDb().finally(() => process.exit(0));
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
