import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

/**
 * Isolated integration tests for Step 4B predictions, scoring rules, extras handling,
 * single-run transaction safety, WebSocket updates, and leaderboard tie-breaking/privacy.
 * Uses a temporary SQLite database and ephemeral TCP port so live data is untouched.
 */
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-step4b-'));
const tempDbPath = path.join(tempDir, 'test.db');

process.env.DATABASE_PATH = tempDbPath;
process.env.JWT_SECRET = 'test-step4b-jwt-secret-key-at-least-32-bytes';
process.env.ADMIN_EMAIL = 'admin-pred@krikbuzz.local';
process.env.ADMIN_PASSWORD = 'StrongAdminPassword123!';
process.env.DEMO_BALL_INTERVAL_MS = '60000';

let server: http.Server;
let wsBaseUrl: string;
let app: ReturnType<typeof import('../server/app.ts')['createApiApp']>;
let closeDbFn: () => void;
let stopSimFn: () => void;
let closeWsFn: () => void;
let ballSim: typeof import('../server/simulator/ballSimulator.ts')['ballSimulator'];
let scoreTx: typeof import('../server/db/predictionsRepo.ts')['scoreOverPredictionsTransaction'];
let createPredictionDirect: typeof import('../server/db/predictionsRepo.ts')['createPrediction'];
let getDbFn: typeof import('../server/db/connection.ts')['getDb'];
let matchStoreRef: typeof import('../server/services/matchStore.ts')['matchStore'];

interface TestUser {
  token: string;
  id: string;
  name: string;
  email: string;
}

const users: Record<'alice' | 'bob' | 'cara' | 'dave', TestUser> = {} as Record<
  'alice' | 'bob' | 'cara' | 'dave',
  TestUser
>;

async function signupTestUser(key: keyof typeof users, name: string, email: string) {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'StrongFanPassword123!',
    name,
  });
  expect(res.status).toBe(201);
  users[key] = {
    token: res.body.token,
    id: res.body.user.id,
    name: res.body.user.name,
    email: res.body.user.email,
  };
}

function waitForScoringWsMessages(ws: WebSocket, timeoutMs = 4000) {
  return new Promise<{
    leaderboard: Array<{ userId: string; name: string; points: number; rank: number }>;
    results: Array<{ userId: string; over: number; points: number; status: string }>;
  }>((resolve, reject) => {
    let leaderboard: Array<{ userId: string; name: string; points: number; rank: number }> | null =
      null;
    const results: Array<{ userId: string; over: number; points: number; status: string }> = [];

    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for WS leaderboard/prediction_result messages.`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        leaderboard?: Array<{ userId: string; name: string; points: number; rank: number }>;
        userId?: string;
        over?: number;
        points?: number;
        status?: string;
      };
      if (msg.type === 'prediction_result' && msg.userId && typeof msg.points === 'number') {
        results.push({
          userId: msg.userId,
          over: msg.over ?? -1,
          points: msg.points,
          status: msg.status ?? '',
        });
      }
      if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
        leaderboard = msg.leaderboard;
      }
      if (leaderboard !== null && results.length > 0) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve({ leaderboard, results });
      }
    };

    ws.on('message', onMessage);
  });
}

beforeAll(async () => {
  const { createApiApp, attachFinalErrorHandlers } = await import('../server/app.ts');
  const { runMigrations } = await import('../server/db/migrations.ts');
  const { seedAdminUser } = await import('../server/db/seedAdmin.ts');
  const { closeDb, getDb } = await import('../server/db/connection.ts');
  const { wsHub } = await import('../server/services/wsHub.ts');
  const { ballSimulator } = await import('../server/simulator/ballSimulator.ts');
  const { createMatchRecord, matchStore } = await import('../server/services/matchStore.ts');
  const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');
  const { createPrediction, scoreOverPredictionsTransaction } = await import(
    '../server/db/predictionsRepo.ts'
  );

  closeDbFn = closeDb;
  stopSimFn = () => ballSimulator.stop();
  closeWsFn = () => wsHub.close();
  ballSim = ballSimulator;
  scoreTx = scoreOverPredictionsTransaction;
  createPredictionDirect = createPrediction;
  getDbFn = getDb;
  matchStoreRef = matchStore;

  runMigrations();
  seedAdminUser();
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
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  await signupTestUser('alice', 'Alice Fan', 'alice-secret@example.com');
  await signupTestUser('bob', 'Bob Fan', 'bob-secret@example.com');
  await signupTestUser('cara', 'Cara Fan', 'cara-secret@example.com');
  await signupTestUser('dave', 'Dave Fan', 'dave-secret@example.com');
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

describe('Krikbuzz Live Step 4B predictions & leaderboard', () => {
  it('returns 401 for unauthenticated prediction POST and GET /predictions/me', async () => {
    const postRes = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(postRes.status).toBe(401);

    const meRes = await request(app).get('/api/matches/demo/predictions/me');
    expect(meRes.status).toBe(401);
  });

  it('returns 400 for an invalid bucket value', async () => {
    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.alice.token}`)
      .send({ innings: 1, over: 0, bucket: '15+' });
    expect(res.status).toBe(400);
  });

  it('accepts valid predictions (201) for the upcoming over and rejects duplicates (409)', async () => {
    const alicePick = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.alice.token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(alicePick.status).toBe(201);
    expect(alicePick.body).toMatchObject({
      userId: users.alice.id,
      matchId: 'demo',
      innings: 1,
      over: 0,
      bucket: '6-10',
      status: 'pending',
      points: 0,
    });

    // Duplicate for the exact same fan and over must return 409.
    const dupRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.alice.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(dupRes.status).toBe(409);

    // Other fans can still predict over 0 before the first delivery is bowled.
    const bobPick = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.bob.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(bobPick.status).toBe(201);

    const caraPick = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.cara.token}`)
      .send({ innings: 1, over: 0, bucket: '11+' });
    expect(caraPick.status).toBe(201);
  });

  it('locks over 0 immediately after a wide delivery (even with 0 legal balls) and rejects with 409', async () => {
    // Bowl a wide (extra, NOT a legal ball). Total runs so far = 1, legalBalls = 0.
    ballSim.triggerNextBall('demo', {
      runs: 0,
      extras: 'wide',
      extraRuns: 1,
      isWicket: false,
      wicketType: null,
    });

    // Over 0 has started, so Dave must receive 409 "Predictions are locked for this over".
    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.dave.token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(lockedRes.status).toBe(409);
    expect(lockedRes.body.error).toBe('Predictions are locked for this over');

    // Upcoming open over should now be over 1 (0-based).
    const meRes = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.dave.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.openOver).toBe(1);
    expect(meRes.body.state).toBe('open');
  });

  it('does not score on extras before 6 legal balls, includes extras in total, and scores exact=10 / adjacent=3 / miss=0 exactly once', async () => {
    const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    const wsPromise = waitForScoringWsMessages(ws);

    // So far over 0 has 1 wide (1 run, 0 legal balls).
    // Add 1 no-ball (1 extra run, 0 legal balls) -> 2 runs, 0 legal balls.
    ballSim.triggerNextBall('demo', {
      runs: 0,
      extras: 'no-ball',
      extraRuns: 1,
      isWicket: false,
      wicketType: null,
    });

    // Add 5 legal deliveries: 4 + 0 + 0 + 0 + 0 = 4 bat runs (total so far = 6 runs, 5 legal balls).
    ballSim.triggerNextBall('demo', {
      runs: 4,
      extras: 'none',
      extraRuns: 0,
      isWicket: false,
      wicketType: null,
    });
    for (let i = 0; i < 4; i += 1) {
      ballSim.triggerNextBall('demo', {
        runs: 0,
        extras: 'none',
        extraRuns: 0,
        isWicket: false,
        wicketType: null,
      });
    }

    // MUST still be pending after only 5 legal balls (despite 7 total deliveries!).
    const midOverMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.alice.token}`);
    expect(midOverMe.body.predictions[0].status).toBe('pending');
    expect(midOverMe.body.predictions[0].points).toBe(0);

    // 6th legal ball: dot (0 runs).
    // Over 0 total = 1 (wide) + 1 (no-ball) + 4 = 6 runs -> bucket "6-10".
    // (Without extras it would have been 4 runs -> bucket "0-5"! Proves extras are counted.)
    ballSim.triggerNextBall('demo', {
      runs: 0,
      extras: 'none',
      extraRuns: 0,
      isWicket: false,
      wicketType: null,
    });

    const wsData = await wsPromise;
    ws.close();

    // Verify Alice (6-10 exact = 10), Bob (0-5 adjacent = 3), Cara (11+ adjacent = 3).
    const aliceMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.alice.token}`);
    expect(aliceMe.body.predictions[0]).toMatchObject({ status: 'won', points: 10 });

    const bobMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.bob.token}`);
    expect(bobMe.body.predictions[0]).toMatchObject({ status: 'near', points: 3 });

    const caraMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.cara.token}`);
    expect(caraMe.body.predictions[0]).toMatchObject({ status: 'near', points: 3 });

    // Confirm WebSocket broadcast pushed both prediction_result and leaderboard.
    expect(wsData.results.length).toBe(3);
    expect(wsData.leaderboard.length).toBe(3);

    // Running scoring a second time for the exact same over must be a strict no-op.
    const secondRun = scoreTx('demo', 1, 1, 0, 6);
    expect(secondRun).toEqual([]);

    // Confirm 0 points when predicting 0-5 and actual is 11+ (tested on over 1).
    const daveOver1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${users.dave.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(daveOver1.status).toBe(201);

    // Bowl six 2s = 12 runs -> bucket "11+". Dave picked "0-5" -> miss (0 pts).
    for (let i = 0; i < 6; i += 1) {
      ballSim.triggerNextBall('demo', {
        runs: 2,
        extras: 'none',
        extraRuns: 0,
        isWicket: false,
        wicketType: null,
      });
    }

    const daveMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${users.dave.token}`);
    expect(daveMe.body.predictions[0]).toMatchObject({ status: 'lost', points: 0 });
  });

  it('orders leaderboard by points DESC, correctCount DESC, earlier first prediction ASC, and never exposes email', async () => {
    // Use an isolated match_number = 99 directly in SQLite to assert all tie-break rules cleanly.
    const db = getDbFn();
    const record = matchStoreRef.getRecord('demo')!;
    const prevMatchNumber = record.matchNumber;

    // 1. Alice: 10 pts, 1 exact (created at T+30)
    createPredictionDirect({
      userId: users.alice.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 0,
      bucket: '6-10',
      createdAt: '2026-01-01T00:00:30.000Z',
    });
    // 2. Bob: 10 pts, 1 exact (created at T+10 — earlier than Alice -> ranks above Alice!)
    createPredictionDirect({
      userId: users.bob.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 0,
      bucket: '6-10',
      createdAt: '2026-01-01T00:00:10.000Z',
    });
    // 3. Cara: 6 pts, 0 exact (two adjacent 'near' predictions of 3 pts each)
    createPredictionDirect({
      userId: users.cara.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 0,
      bucket: '0-5',
      createdAt: '2026-01-01T00:00:01.000Z',
    });
    createPredictionDirect({
      userId: users.cara.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 1,
      bucket: '0-5',
      createdAt: '2026-01-01T00:01:01.000Z',
    });
    // 4. Dave: 10 pts, 0 exact? No, give Dave 3 + 0 on match 99? Better: test exact vs non-exact on same points:
    // Give Dave 13 pts (10 + 3) so he's #1 clearly.
    createPredictionDirect({
      userId: users.dave.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 0,
      bucket: '6-10',
      createdAt: '2026-01-01T00:00:50.000Z',
    });
    createPredictionDirect({
      userId: users.dave.id,
      matchId: 'demo',
      matchNumber: 99,
      innings: 1,
      over: 1,
      bucket: '0-5',
      createdAt: '2026-01-01T00:01:50.000Z',
    });

    // Score over 0 = 8 runs ("6-10"), over 1 = 8 runs ("6-10").
    scoreTx('demo', 99, 1, 0, 8);
    scoreTx('demo', 99, 1, 1, 8);

    // Temporarily point current matchNumber at 99 to test GET /api/matches/demo/leaderboard.
    record.matchNumber = 99;
    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    record.matchNumber = prevMatchNumber;

    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard.map((e: { userId: string }) => e.userId)).toEqual([
      users.dave.id, // 13 pts
      users.bob.id, // 10 pts, earlier created_at than Alice
      users.alice.id, // 10 pts, later created_at
      users.cara.id, // 6 pts (2 adjacent)
    ]);

    // Verify emails are NEVER exposed anywhere in the JSON response.
    const rawJson = JSON.stringify(lbRes.body);
    expect(rawJson).not.toContain('alice-secret@example.com');
    expect(rawJson).not.toContain('bob-secret@example.com');
    expect(rawJson).not.toContain('cara-secret@example.com');
    expect(rawJson).not.toContain('dave-secret@example.com');
    expect(rawJson).not.toContain('email');

    // Cleanly verify ?scope=all includes both match 1 and match 99 totals.
    const allRes = await request(app).get('/api/matches/demo/leaderboard?scope=all');
    expect(allRes.status).toBe(200);
    expect(allRes.body.scope).toBe('all');
    const aliceAll = allRes.body.leaderboard.find(
      (e: { userId: string }) => e.userId === users.alice.id,
    );
    expect(aliceAll.points).toBe(20); // 10 from match #1 + 10 from match #99

    // Test exact tie-break on correctCount DESC:
    // Create match 100 where UserA has 10 pts from 1 exact, UserB has 10 pts? (Wait: with buckets 10/3/0,
    // 3+3+3=9 vs 10; confirm SQL handles correctCount DESC as well by testing seeded rows directly.)
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 0, '0-5', 'near', 3, '2026-01-01T00:00:01.000Z')`,
    ).run('tie-1', users.cara.id);
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 1, '0-5', 'near', 3, '2026-01-01T00:00:02.000Z')`,
    ).run('tie-2', users.cara.id);
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 2, '0-5', 'near', 3, '2026-01-01T00:00:03.000Z')`,
    ).run('tie-3', users.cara.id);
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 3, '0-5', 'won', 1, '2026-01-01T00:00:04.000Z')`,
    ).run('tie-4', users.cara.id);
    // Give Bob exact 10 pts with 1 correct later than Cara, wait — Cara now has 10 pts & 1 correct too,
    // so give Bob 10 pts with 2 'won' rows (sum 10) to prove correctCount beats earlier created_at!
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 0, '6-10', 'won', 5, '2026-01-01T00:05:00.000Z')`,
    ).run('tie-5', users.bob.id);
    db.prepare(
      `INSERT INTO predictions (id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at)
       VALUES (?, ?, 'demo', 100, 1, 1, '6-10', 'won', 5, '2026-01-01T00:06:00.000Z')`,
    ).run('tie-6', users.bob.id);

    record.matchNumber = 100;
    const tieRes = await request(app).get('/api/matches/demo/leaderboard');
    record.matchNumber = prevMatchNumber;

    expect(tieRes.status).toBe(200);
    // Both have 10 pts, Bob has correctCount=2 vs Cara's correctCount=1 -> Bob ranks #1 even though later!
    expect(tieRes.body.leaderboard.map((e: { userId: string }) => e.userId)).toEqual([
      users.bob.id,
      users.cara.id,
    ]);
  });

  it('starts a clean leaderboard for the next match while preserving past match rows', async () => {
    const newState = ballSim.forceResetMatch('demo');
    expect(newState).not.toBeNull();
    expect(newState!.matchNumber).toBe(2);

    const lbMatch2 = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbMatch2.status).toBe(200);
    expect(lbMatch2.body.leaderboard).toEqual([]);

    const lbAll = await request(app).get('/api/matches/demo/leaderboard?scope=all');
    expect(lbAll.status).toBe(200);
    expect(lbAll.body.leaderboard.length).toBeGreaterThanOrEqual(4);
  });
});
