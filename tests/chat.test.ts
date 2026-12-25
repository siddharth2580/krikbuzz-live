import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { setupPgTestSchema, type TestSchemaHandle } from './helpers/pgTestDb.ts';

/**
 * Mock `@google/genai` so tests never hit the network and can deterministically
 * verify allow verdicts, block verdicts, and 3-second timeout fallbacks.
 */
const mockCreateInteraction = vi.fn();

vi.mock('@google/genai', () => {
  return {
    GoogleGenAI: class MockGoogleGenAI {
      public interactions = {
        create: mockCreateInteraction,
      };
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      constructor(_opts?: unknown) {}
    },
  };
});

/**
 * Isolated integration tests for Step 5 realtime fan chat, sliding-window rate limiting,
 * two-stage moderation (local blocklist + Gemini with 3s timeout fallback), WebSocket fan-out,
 * initial 20-message WS history, and privacy guarantees.
 */
process.env.JWT_SECRET = 'test-step5-jwt-secret-key-at-least-32-bytes';
process.env.GEMINI_API_KEY = 'fake-test-gemini-key-never-log-me';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
process.env.DEMO_BALL_INTERVAL_MS = '60000';

let testSchema: TestSchemaHandle | null = null;
let server: http.Server;
let wsBaseUrl: string;
let app: ReturnType<typeof import('../server/app.ts')['createApiApp']>;
let closeDbFn: (() => Promise<void>) | undefined;
let closeWsFn: () => void;
let resetRateLimitFn: () => void;
let resetModerationCacheFn: () => void;

const SECRET_FAN_EMAIL = 'chatter-secret@example.com';
let fanToken = '';
let fanUserId = '';
let otherFanToken = '';

function waitForWsMessage<T = Record<string, unknown>>(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 4000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Timed out waiting for expected WebSocket message.'));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(parsed as T);
      }
    };

    ws.on('message', onMessage);
  });
}

beforeAll(async () => {
  testSchema = await setupPgTestSchema('step5');

  const { createApiApp, attachFinalErrorHandlers } = await import('../server/app.ts');
  const { runMigrations } = await import('../server/db/migrations.ts');
  const { closeDb } = await import('../server/db/connection.ts');
  const { wsHub } = await import('../server/services/wsHub.ts');
  const { createMatchRecord, matchStore } = await import('../server/services/matchStore.ts');
  const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');
  const { resetChatRateLimiter } = await import('../server/services/chatRateLimiter.ts');
  const { resetModerationClientCache } = await import('../server/services/moderationService.ts');

  closeDbFn = closeDb;
  closeWsFn = () => wsHub.close();
  resetRateLimitFn = resetChatRateLimiter;
  resetModerationCacheFn = resetModerationClientCache;

  await runMigrations();
  await matchStore.setMatch(createMatchRecord('demo', INDIA, AUSTRALIA, DEMO_VENUE, 1));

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

  const res1 = await request(app).post('/api/auth/signup').send({
    email: SECRET_FAN_EMAIL,
    password: 'StrongPassword123!',
    name: 'Virat Fan',
  });
  expect(res1.status).toBe(201);
  fanToken = res1.body.token;
  fanUserId = res1.body.user.id;

  const res2 = await request(app).post('/api/auth/signup').send({
    email: 'other-secret@example.com',
    password: 'StrongPassword123!',
    name: 'Rohit Fan',
  });
  expect(res2.status).toBe(201);
  otherFanToken = res2.body.token;
});

beforeEach(() => {
  mockCreateInteraction.mockReset();
  resetRateLimitFn();
  resetModerationCacheFn();
  // Default mocked Gemini verdict: allow clean messages.
  mockCreateInteraction.mockResolvedValue({
    output_text: JSON.stringify({ allowed: true, reason: '' }),
  });
});

afterAll(async () => {
  closeWsFn?.();
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await closeDbFn?.();
  await testSchema?.cleanup();
});

describe('Krikbuzz Live Step 5 realtime fan chat', () => {
  it('returns 401 when posting without a Bearer token', async () => {
    const res = await request(app)
      .post('/api/matches/demo/chat')
      .send({ text: 'Hello everyone!' });
    expect(res.status).toBe(401);
  });

  it('returns 400 for empty/whitespace text and text longer than 200 characters', async () => {
    const emptyRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '    ' });
    expect(emptyRes.status).toBe(400);

    const tooLongRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'a'.repeat(201) });
    expect(tooLongRes.status).toBe(400);
  });

  it('saves valid messages (201), broadcasts to another WS client, and sends last 20 messages on connect', async () => {
    const listener = new WebSocket(`${wsBaseUrl}/ws?matchId=demo`);
    const historyPromise = waitForWsMessage<{ type: string; messages: unknown[] }>(
      listener,
      (m) => m.type === 'chat:history',
    );
    await new Promise<void>((resolve) => listener.on('open', () => resolve()));
    const initialHistory = await historyPromise;
    expect(initialHistory.type).toBe('chat:history');
    expect(Array.isArray(initialHistory.messages)).toBe(true);

    const chatPromise = waitForWsMessage<{
      type: string;
      message: { id: string; userId: string; name: string; text: string; createdAt: string };
    }>(listener, (m) => m.type === 'chat');

    const postRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '  What a cracking cover drive!  ' });

    expect(postRes.status).toBe(201);
    expect(postRes.body.message).toMatchObject({
      userId: fanUserId,
      name: 'Virat Fan',
      text: 'What a cracking cover drive!',
    });

    const broadcast = await chatPromise;
    expect(broadcast.type).toBe('chat');
    expect(broadcast.message).toEqual(postRes.body.message);
    expect(mockCreateInteraction).toHaveBeenCalledTimes(1);
    expect(mockCreateInteraction.mock.calls[0][0].model).toBe('gemini-2.5-flash');

    listener.close();
  });

  it('returns 429 with retryAfterSeconds on the 6th message within 10 seconds', async () => {
    for (let i = 1; i <= 5; i += 1) {
      const okRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${otherFanToken}`)
        .send({ text: `Cheer number ${i}!` });
      expect(okRes.status).toBe(201);
    }

    const sixthRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${otherFanToken}`)
      .send({ text: 'Cheer number 6!' });

    expect(sixthRes.status).toBe(429);
    expect(typeof sixthRes.body.retryAfterSeconds).toBe('number');
    expect(sixthRes.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('blocks abusive messages (422) via both local fast path and Gemini without saving them', async () => {
    const beforeRes = await request(app).get('/api/matches/demo/chat');
    const beforeCount = beforeRes.body.messages.length;

    // 1. Local blocklist fast path (must NOT even call Gemini).
    const localBlocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'I will kill you after this over' });
    expect(localBlocked.status).toBe(422);
    expect(localBlocked.body.error).toBe('Message blocked by moderation');
    expect(mockCreateInteraction).not.toHaveBeenCalled();

    // 2. Gemini moderation block verdict (passes local check, blocked by AI).
    mockCreateInteraction.mockResolvedValueOnce({
      output_text: JSON.stringify({ allowed: false, reason: 'Targeted harassment' }),
    });
    const aiBlocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Subtle targeted harassment message' });
    expect(aiBlocked.status).toBe(422);
    expect(aiBlocked.body).toEqual({
      error: 'Message blocked by moderation',
      reason: 'Targeted harassment',
    });

    const afterRes = await request(app).get('/api/matches/demo/chat');
    expect(afterRes.body.messages.length).toBe(beforeCount);
  });

  it('blocks "you are an idiot, I hate you" (422), allows cricket banter (201), and still blocks local words when Gemini fails', async () => {
    const beforeRes = await request(app).get('/api/matches/demo/chat');
    const beforeCount = beforeRes.body.messages.length;

    // 1. Exact reported bug message must return 422 and never be saved.
    const bugMsg = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'you are an idiot, I hate you' });
    expect(bugMsg.status).toBe(422);
    expect(bugMsg.body.error).toBe('Message blocked by moderation');

    // 2. Even if Gemini throws an error, local blocklist must still block obfuscated & Hinglish abuse.
    mockCreateInteraction.mockRejectedValue(new Error('Simulated Gemini outage'));
    for (const bad of ['stuuuup!d', 'bhenchod', 'l0ser', 's h u t  u p']) {
      const blockedRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: bad });
      expect(blockedRes.status).toBe(422);
    }

    const midRes = await request(app).get('/api/matches/demo/chat');
    expect(midRes.body.messages.length).toBe(beforeCount);

    // 3. Normal cricket banter & criticism of play must be allowed (201).
    resetRateLimitFn();
    mockCreateInteraction.mockResolvedValue({
      output_text: JSON.stringify({ allowed: true, reason: '' }),
    });
    const cheerRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Great shot!' });
    expect(cheerRes.status).toBe(201);

    const critiqueRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'terrible bowling today' });
    expect(critiqueRes.status).toBe(201);
  });

  it('falls back to local check when Gemini times out after 3 seconds and never logs the API key', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Simulate a hung Gemini call that never finishes inside the 3s timeout.
    mockCreateInteraction.mockImplementationOnce(
      () => new Promise(() => {}),
    );

    const start = Date.now();
    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Hope the next ball is a six!' });
    const elapsed = Date.now() - start;

    expect(res.status).toBe(201);
    expect(elapsed).toBeGreaterThanOrEqual(2900);
    expect(elapsed).toBeLessThan(5500);
    expect(warnSpy).toHaveBeenCalled();
    const allWarnings = warnSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(allWarnings).not.toContain('fake-test-gemini-key-never-log-me');
    warnSpy.mockRestore();
  }, 10_000);

  it('GET /api/matches/:id/chat returns oldest-first messages and never exposes email', async () => {
    const res = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.messages)).toBe(true);
    expect(res.body.messages.length).toBeGreaterThanOrEqual(2);

    // Ensure chronological order (oldest first).
    for (let i = 1; i < res.body.messages.length; i += 1) {
      expect(
        res.body.messages[i].createdAt.localeCompare(res.body.messages[i - 1].createdAt),
      ).toBeGreaterThanOrEqual(0);
    }

    const rawJson = JSON.stringify(res.body);
    expect(rawJson).not.toContain(SECRET_FAN_EMAIL);
    expect(rawJson).not.toContain('other-secret@example.com');
    expect(rawJson).not.toContain('email');
    expect(rawJson).not.toContain('password');

    // Verify connecting a new WS client receives the stored messages (capped at 20).
    const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo`);
    const history = await waitForWsMessage<{ type: string; messages: unknown[] }>(
      ws,
      (m) => m.type === 'chat:history',
    );
    ws.close();
    expect(history.messages.length).toBe(Math.min(res.body.messages.length, 20));
    expect(JSON.stringify(history)).not.toContain(SECRET_FAN_EMAIL);
  });
});
