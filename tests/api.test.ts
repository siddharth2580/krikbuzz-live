import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

/**
 * Isolated integration tests for Step 4A API contract, auth, RBAC, `since` replay,
 * and WebSocket gap-free replay. Uses a temporary SQLite DB and ephemeral port (0)
 * so tests never touch the live `./data/krikbuzz.db` file or port 3000.
 */
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-step4a-'));
const tempDbPath = path.join(tempDir, 'test.db');

const TEST_ADMIN_EMAIL = 'admin-test@krikbuzz.local';
const TEST_ADMIN_PASSWORD = 'StrongAdminPassword123!';
const TEST_FAN_EMAIL = 'fan-test@krikbuzz.local';
const TEST_FAN_PASSWORD = 'StrongFanPassword123!';

process.env.DATABASE_PATH = tempDbPath;
process.env.JWT_SECRET = 'test-jwt-secret-key-at-least-32-bytes-long';
process.env.ADMIN_EMAIL = TEST_ADMIN_EMAIL;
process.env.ADMIN_PASSWORD = TEST_ADMIN_PASSWORD;
process.env.DEMO_BALL_INTERVAL_MS = '60000'; // Keep background interval quiet during deterministic tests.

let server: http.Server;
let baseUrl: string;
let wsBaseUrl: string;
let app: ReturnType<typeof import('../server/app.ts')['createApiApp']>;
let closeDbFn: () => void;
let stopSimFn: () => void;
let closeWsFn: () => void;
let fanToken = '';
let adminToken = '';

/**
 * Helper to open a WebSocket, wait for `expectedCount` messages of `type: 'ball'`,
 * and cleanly close the socket afterwards.
 */
function collectWsBallMessages(url: string, expectedCount: number, timeoutMs = 4000) {
  return new Promise<Array<{ type: string; seq: number; ball: { seq: number }; state: unknown }>>(
    (resolve, reject) => {
      const received: Array<{ type: string; seq: number; ball: { seq: number }; state: unknown }> =
        [];
      const ws = new WebSocket(url);

      const timer = setTimeout(() => {
        ws.close();
        reject(
          new Error(
            `Timed out waiting for ${expectedCount} WS ball messages (got ${received.length}).`,
          ),
        );
      }, timeoutMs);

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          seq?: number;
          ball?: { seq: number };
          state?: unknown;
        };
        if (msg.type === 'ball' && typeof msg.seq === 'number' && msg.ball) {
          received.push({
            type: msg.type,
            seq: msg.seq,
            ball: msg.ball,
            state: msg.state,
          });
          if (received.length >= expectedCount) {
            clearTimeout(timer);
            ws.close();
            resolve(received);
          }
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    },
  );
}

beforeAll(async () => {
  const { createApiApp, attachFinalErrorHandlers } = await import('../server/app.ts');
  const { runMigrations } = await import('../server/db/migrations.ts');
  const { seedAdminUser } = await import('../server/db/seedAdmin.ts');
  const { closeDb } = await import('../server/db/connection.ts');
  const { wsHub } = await import('../server/services/wsHub.ts');
  const { ballSimulator } = await import('../server/simulator/ballSimulator.ts');
  const { matchStore } = await import('../server/services/matchStore.ts');
  const { createMatchRecord } = await import('../server/services/matchStore.ts');
  const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');

  closeDbFn = closeDb;
  stopSimFn = () => ballSimulator.stop();
  closeWsFn = () => wsHub.close();

  runMigrations();
  seedAdminUser();

  // Seed the demo match without starting a fast background timer so ball sequences are deterministic.
  matchStore.setMatch(createMatchRecord('demo', INDIA, AUSTRALIA, DEMO_VENUE, 1));

  app = createApiApp();
  attachFinalErrorHandlers(app);
  server = http.createServer(app);
  wsHub.attach(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected HTTP server to bind to an ephemeral TCP port.');
  }
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  stopSimFn?.();
  closeWsFn?.();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  closeDbFn?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('Krikbuzz Live Step 4A API & WebSocket contract', () => {
  it('GET /api/health returns exact { status: "ok" }', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/auth/signup creates a fan user and never exposes password_hash', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      email: TEST_FAN_EMAIL,
      password: TEST_FAN_PASSWORD,
      name: 'Test Fan',
      role: 'admin', // Attempted privilege escalation must be ignored.
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      email: TEST_FAN_EMAIL,
      name: 'Test Fan',
      role: 'fan',
    });
    expect(res.body.user.password_hash).toBeUndefined();
    expect(res.body.user.passwordHash).toBeUndefined();
    fanToken = res.body.token;
  });

  it('POST /api/auth/login succeeds with valid credentials for fan and seeded admin', async () => {
    const fanRes = await request(app).post('/api/auth/login').send({
      email: TEST_FAN_EMAIL.toUpperCase(),
      password: TEST_FAN_PASSWORD,
    });
    expect(fanRes.status).toBe(200);
    expect(typeof fanRes.body.token).toBe('string');
    expect(fanRes.body.user.role).toBe('fan');
    expect(fanRes.body.user.password_hash).toBeUndefined();

    const adminRes = await request(app).post('/api/auth/login').send({
      email: TEST_ADMIN_EMAIL,
      password: TEST_ADMIN_PASSWORD,
    });
    expect(adminRes.status).toBe(200);
    expect(typeof adminRes.body.token).toBe('string');
    expect(adminRes.body.user.role).toBe('admin');
    adminToken = adminRes.body.token;
  });

  it('POST /api/auth/login returns 401 with a generic message on wrong password', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: TEST_FAN_EMAIL,
      password: 'WrongPassword999!',
    });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password.');
    expect(res.body.token).toBeUndefined();
  });

  it('POST /api/matches/:id/simulate returns 401 without token and 403 for fan', async () => {
    const unauthRes = await request(app)
      .post('/api/matches/demo/simulate')
      .send({ action: 'next' });
    expect(unauthRes.status).toBe(401);

    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'next' });
    expect(fanRes.status).toBe(403);
  });

  it('POST /api/matches/:id/simulate allows admin to trigger next balls and reset', async () => {
    const next1 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'next' });
    expect(next1.status).toBe(200);
    expect(next1.body.ball.seq).toBe(1);

    const next2 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'next' });
    expect(next2.status).toBe(200);
    expect(next2.body.ball.seq).toBe(2);

    const next3 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'next' });
    expect(next3.status).toBe(200);
    expect(next3.body.ball.seq).toBe(3);

    // Reset keeps ballSequence monotonic so replay cursors never collide.
    const resetRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'reset' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.action).toBe('reset');

    const next4 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'next' });
    expect(next4.status).toBe(200);
    expect(next4.body.ball.seq).toBe(4);
  });

  it('GET /api/matches/:id/balls?since=<seq> returns only newer balls oldest-first', async () => {
    const res = await request(app).get('/api/matches/demo/balls?since=1');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.balls)).toBe(true);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3, 4]);
    expect(baseUrl.startsWith('http://')).toBe(true);
  });

  it('WebSocket replay /ws?matchId=demo&since=<seq> returns missed balls in order with no duplicates', async () => {
    const replayed = await collectWsBallMessages(`${wsBaseUrl}/ws?matchId=demo&since=1`, 3);
    expect(replayed.map((m) => m.type)).toEqual(['ball', 'ball', 'ball']);
    expect(replayed.map((m) => m.seq)).toEqual([2, 3, 4]);
    expect(replayed.map((m) => m.ball.seq)).toEqual([2, 3, 4]);
  });
});
