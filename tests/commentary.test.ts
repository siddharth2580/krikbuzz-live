import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { BallEvent } from '../server/types.ts';
import { setupPgTestSchema, type TestSchemaHandle } from './helpers/pgTestDb.ts';

/**
 * Mock `@google/genai` so tests never make network requests and can
 * deterministically test latency, 4-second timeouts, sanitization, and
 * the max-3 concurrency limit.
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

process.env.JWT_SECRET = 'test-step6a-jwt-secret-key-at-least-32-bytes';
process.env.GEMINI_API_KEY = 'fake-step6a-gemini-key-never-log-me';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
process.env.DEMO_BALL_INTERVAL_MS = '60000';

const hasPgTestUrl = Boolean(
  (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim(),
);

function makeSampleBall(seq: number, overrides: Partial<BallEvent> = {}): BallEvent {
  return {
    id: `demo-m1-b${seq}`,
    seq,
    sequence: seq,
    matchId: 'demo',
    innings: 1,
    over: 0,
    ballInOver: ((seq - 1) % 6) + 1,
    overLabel: `0.${((seq - 1) % 6) + 1}`,
    batsman: 'Virat Kohli',
    bowler: 'Pat Cummins',
    runs: 4,
    extras: 'none',
    extraRuns: 0,
    totalRuns: 4,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedBatsman: null,
    commentary: 'FOUR! Virat Kohli finds the gap off Pat Cummins with crisp timing.',
    ai_commentary: null,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function waitForWsMessage<T = Record<string, unknown>>(
  ws: WebSocket,
  predicate: (msg: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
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

describe('Step 6A AI commentary service (mocked Gemini, no DB required)', () => {
  beforeEach(async () => {
    vi.useRealTimers();
    mockCreateInteraction.mockReset();
    const { resetCommentaryClientCache } = await import('../server/services/commentaryService.ts');
    resetCommentaryClientCache();
  });

  it('sends only ball data with temperature 0.7 and returns sanitized plain text (max 25 words)', async () => {
    const { generateAiCommentary } = await import('../server/services/commentaryService.ts');

    const longMarkdown =
      '**BOOM!** "Pat Cummins bowls a *sharp* delivery to Virat Kohli who crunches four runs through extra cover with pure power and timing across the fast outfield today indeed extra words here!"\nSecond line ignored?';
    mockCreateInteraction.mockResolvedValueOnce({ output_text: longMarkdown });

    const ball = makeSampleBall(1, {
      batsman: 'Virat Kohli',
      bowler: 'Pat Cummins',
      runs: 4,
      extras: 'none',
      extraRuns: 0,
      isWicket: true,
      wicketType: 'caught',
      overLabel: '2.3',
    });

    const result = await generateAiCommentary(ball);
    expect(mockCreateInteraction).toHaveBeenCalledTimes(1);

    const callArgs = mockCreateInteraction.mock.calls[0][0] as {
      model: string;
      input: string;
      generation_config: { temperature: number };
      store: boolean;
    };
    expect(callArgs.model).toBe('gemini-2.5-flash');
    expect(callArgs.generation_config.temperature).toBe(0.7);
    expect(callArgs.store).toBe(false);
    expect(callArgs.input).toContain('over: 2.3');
    expect(callArgs.input).toContain('bowler: Pat Cummins');
    expect(callArgs.input).toContain('batsman: Virat Kohli');
    expect(callArgs.input).toContain('runs: 4');
    expect(callArgs.input).toContain('extras: none');
    expect(callArgs.input).toContain('wicketType: caught');
    // Must never embed the template commentary or unprovided score stats.
    expect(callArgs.input).not.toContain(ball.commentary);

    expect(result).toBeTruthy();
    expect(result).not.toMatch(/[*_`#>\r\n]/);
    expect((result as string).split(/\s+/).length).toBeLessThanOrEqual(25);
  });

  it('times out after 4 seconds, returns null to keep template text, and never logs the API key', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { COMMENTARY_TIMEOUT_MS, generateAiCommentary, getInFlightCommentaryCount } =
      await import('../server/services/commentaryService.ts');

    // Simulate a hung Gemini call that never resolves.
    mockCreateInteraction.mockImplementationOnce(() => new Promise(() => {}));

    const promise = generateAiCommentary(makeSampleBall(2));
    expect(getInFlightCommentaryCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(COMMENTARY_TIMEOUT_MS + 50);
    const result = await promise;

    expect(result).toBeNull();
    expect(getInFlightCommentaryCount()).toBe(0);
    expect(warnSpy).toHaveBeenCalled();

    const warnings = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(warnings).toContain('commentary failed seq=2 reason=timeout');
    expect(warnings).not.toContain('fake-step6a-gemini-key-never-log-me');

    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it('enforces a max concurrency limit of 3 and skips additional simultaneous calls', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const {
      MAX_CONCURRENT_COMMENTARY_CALLS,
      generateAiCommentary,
      getInFlightCommentaryCount,
    } = await import('../server/services/commentaryService.ts');

    expect(MAX_CONCURRENT_COMMENTARY_CALLS).toBe(3);

    const resolvers: Array<(value: { output_text: string }) => void> = [];
    mockCreateInteraction.mockImplementation(
      () =>
        new Promise<{ output_text: string }>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const p1 = generateAiCommentary(makeSampleBall(10));
    const p2 = generateAiCommentary(makeSampleBall(11));
    const p3 = generateAiCommentary(makeSampleBall(12));
    const p4 = generateAiCommentary(makeSampleBall(13));
    const p5 = generateAiCommentary(makeSampleBall(14));

    // Only 3 calls reach Gemini; calls 4 and 5 skip immediately with null.
    expect(mockCreateInteraction).toHaveBeenCalledTimes(3);
    expect(getInFlightCommentaryCount()).toBe(3);
    expect(await p4).toBeNull();
    expect(await p5).toBeNull();

    // Release the 3 active calls and verify all resolve cleanly.
    resolvers.forEach((resolve, idx) =>
      resolve({ output_text: `Crisp shot number ${idx + 1} off Pat Cummins.` }),
    );
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toContain('number 1');
    expect(r2).toContain('number 2');
    expect(r3).toContain('number 3');
    expect(getInFlightCommentaryCount()).toBe(0);

    warnSpy.mockRestore();
  });

  it('updates in-memory ball and emits commentary event without delaying ball emission', async () => {
    const { createMatchRecord, matchStore } = await import('../server/services/matchStore.ts');
    const { generateAiCommentary } = await import('../server/services/commentaryService.ts');
    const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');

    const record = createMatchRecord('step6a-unit', INDIA, AUSTRALIA, DEMO_VENUE, 1);
    const ball = makeSampleBall(7, { matchId: 'step6a-unit' });
    record.balls.push(ball);
    // Prime match in memory without hitting Postgres via the listener map directly.
    const events: Array<{ type: string; seq?: number; text?: string }> = [];
    const unsubscribe = matchStore.subscribe((event) => {
      if (event.type === 'commentary' && event.matchId === 'step6a-unit') {
        events.push({ type: 'commentary', seq: event.seq, text: event.text });
      }
    });

    // Delay mocked Gemini response by 250ms; ball exists immediately with template commentary.
    mockCreateInteraction.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ output_text: 'Virat Kohli drives Pat Cummins firmly for four.' }),
            250,
          ),
        ),
    );

    const start = Date.now();
    const pendingAi = generateAiCommentary(ball);
    const elapsedBeforeAi = Date.now() - start;
    expect(elapsedBeforeAi).toBeLessThan(50);
    expect(ball.ai_commentary).toBeNull();

    const aiText = await pendingAi;
    expect(aiText).toBe('Virat Kohli drives Pat Cummins firmly for four.');

    // Emit commentary upgrade event and verify payload shape.
    matchStore.attachAiCommentary('step6a-unit', ball.seq, aiText as string);
    unsubscribe();

    expect(events).toEqual([
      {
        type: 'commentary',
        seq: 7,
        text: 'Virat Kohli drives Pat Cummins firmly for four.',
      },
    ]);
  });

  it('classifies only wickets, 4s, 6s, wides, no-balls, and last legal ball of over as interesting', async () => {
    const { isInterestingBall, shouldGenerateAiCommentary } = await import(
      '../server/services/commentaryService.ts'
    );

    // Interesting balls (should generate in "important" mode).
    expect(
      isInterestingBall(makeSampleBall(1, { runs: 0, isWicket: true, wicketType: 'bowled', ballInOver: 1 })),
    ).toBe(true);
    expect(isInterestingBall(makeSampleBall(2, { runs: 4, ballInOver: 2 }))).toBe(true);
    expect(isInterestingBall(makeSampleBall(3, { runs: 6, ballInOver: 3 }))).toBe(true);
    expect(
      isInterestingBall(
        makeSampleBall(4, { runs: 0, extras: 'wide', extraRuns: 1, isLegalDelivery: false, ballInOver: 4 }),
      ),
    ).toBe(true);
    expect(
      isInterestingBall(
        makeSampleBall(5, { runs: 0, extras: 'no-ball', extraRuns: 1, isLegalDelivery: false, ballInOver: 5 }),
      ),
    ).toBe(true);
    expect(
      isInterestingBall(makeSampleBall(6, { runs: 0, extras: 'none', isLegalDelivery: true, ballInOver: 6 })),
    ).toBe(true);

    // Routine balls on balls 1-5 (must keep template line in "important" mode).
    expect(isInterestingBall(makeSampleBall(21, { runs: 0, ballInOver: 1 }))).toBe(false);
    expect(isInterestingBall(makeSampleBall(22, { runs: 1, ballInOver: 2 }))).toBe(false);
    expect(isInterestingBall(makeSampleBall(23, { runs: 2, ballInOver: 3 }))).toBe(false);
    expect(isInterestingBall(makeSampleBall(24, { runs: 3, ballInOver: 4 }))).toBe(false);
    expect(
      isInterestingBall(makeSampleBall(25, { runs: 0, extras: 'bye', extraRuns: 1, ballInOver: 5 })),
    ).toBe(false);

    // Mode switching and persisted ai_commentary skip (restart safety).
    const single = makeSampleBall(30, { runs: 1, ballInOver: 2 });
    expect(shouldGenerateAiCommentary(single, 'important')).toBe(false);
    expect(shouldGenerateAiCommentary(single, 'all')).toBe(true);

    const alreadyGenerated = makeSampleBall(31, {
      runs: 6,
      ai_commentary: 'Already saved before restart.',
    });
    expect(shouldGenerateAiCommentary(alreadyGenerated, 'important')).toBe(false);
    expect(shouldGenerateAiCommentary(alreadyGenerated, 'all')).toBe(false);
  });

  it('caches generated ball seqs and skips all calls during a 429 cooldown window', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { generateAiCommentary } = await import('../server/services/commentaryService.ts');

    // Duplicate seq must never invoke Gemini twice.
    mockCreateInteraction.mockResolvedValueOnce({
      output_text: 'Virat Kohli hits Pat Cummins for four.',
    });
    const ball = makeSampleBall(50, { runs: 4 });
    expect(await generateAiCommentary(ball)).toBe('Virat Kohli hits Pat Cummins for four.');
    expect(await generateAiCommentary(ball)).toBeNull();
    expect(mockCreateInteraction).toHaveBeenCalledTimes(1);

    // A 429 triggers cooldown so subsequent balls send zero requests to Gemini.
    mockCreateInteraction.mockRejectedValueOnce(
      Object.assign(new Error('429 Rate limit exceeded'), { status: 429 }),
    );
    expect(await generateAiCommentary(makeSampleBall(51, { runs: 6 }))).toBeNull();
    expect(await generateAiCommentary(makeSampleBall(52, { runs: 4 }))).toBeNull();
    expect(mockCreateInteraction).toHaveBeenCalledTimes(2);

    const warnings = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(warnings).toContain('commentary failed seq=51 reason=quota 429');
    expect(warnings).toContain('commentary failed seq=52 reason=quota 429');
    warnSpy.mockRestore();
  });
});

describe.skipIf(!hasPgTestUrl)(
  'Step 6A PostgreSQL + REST + WebSocket integration (mocked Gemini)',
  () => {
    let testSchema: TestSchemaHandle | null = null;
    let server: http.Server;
    let wsBaseUrl: string;
    let app: ReturnType<typeof import('../server/app.ts')['createApiApp']>;
    let closeDbFn: (() => Promise<void>) | undefined;
    let closeWsFn: () => void;

    beforeAll(async () => {
      testSchema = await setupPgTestSchema('step6a');

      const { createApiApp, attachFinalErrorHandlers } = await import('../server/app.ts');
      const { runMigrations } = await import('../server/db/migrations.ts');
      const { closeDb } = await import('../server/db/connection.ts');
      const { wsHub } = await import('../server/services/wsHub.ts');
      const { createMatchRecord, matchStore } = await import('../server/services/matchStore.ts');
      const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');

      closeDbFn = closeDb;
      closeWsFn = () => wsHub.close();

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
    });

    beforeEach(async () => {
      mockCreateInteraction.mockReset();
      const { resetCommentaryClientCache } = await import('../server/services/commentaryService.ts');
      resetCommentaryClientCache();
    });

    afterAll(async () => {
      closeWsFn?.();
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await closeDbFn?.();
      await testSchema?.cleanup();
    });

    it('broadcasts ball immediately before Gemini resolves, then saves and returns ai_commentary in REST and WS replay', async () => {
      const { ballSimulator } = await import('../server/simulator/ballSimulator.ts');
      const aiLine = 'Pat Cummins concedes four as Virat Kohli times it cleanly.';

      mockCreateInteraction.mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ output_text: aiLine }), 500),
          ),
      );

      const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo`);
      await new Promise<void>((resolve) => ws.on('open', () => resolve()));

      const ballMsgPromise = waitForWsMessage<{ type: string; ball: BallEvent }>(
        ws,
        (m) => m.type === 'ball',
      );
      const commentaryMsgPromise = waitForWsMessage<{
        type: string;
        seq: number;
        text: string;
      }>(ws, (m) => m.type === 'commentary');

      const startedAt = Date.now();
      const triggerResult = await ballSimulator.triggerNextBall('demo', {
        runs: 4,
        extras: 'none',
        extraRuns: 0,
        isWicket: false,
        wicketType: null,
      });
      const triggerElapsed = Date.now() - startedAt;

      expect(triggerResult).not.toBeNull();
      // The simulator must return immediately without waiting for the 500ms Gemini call.
      expect(triggerElapsed).toBeLessThan(350);

      const ballMsg = await ballMsgPromise;
      expect(ballMsg.ball.ai_commentary).toBeNull();
      expect(ballMsg.ball.commentary.length).toBeGreaterThan(0);

      const commentaryMsg = await commentaryMsgPromise;
      expect(commentaryMsg).toEqual({
        type: 'commentary',
        seq: ballMsg.ball.seq,
        text: aiLine,
      });
      ws.close();

      // REST endpoint returns persisted ai_commentary.
      const restRes = await request(app).get('/api/matches/demo/balls?since=0');
      expect(restRes.status).toBe(200);
      const savedBall = restRes.body.balls.find((b: BallEvent) => b.seq === ballMsg.ball.seq);
      expect(savedBall).toBeDefined();
      expect(savedBall.ai_commentary).toBe(aiLine);

      // WebSocket replay includes persisted ai_commentary.
      const replayWs = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=0`);
      const replayPromise = waitForWsMessage<{ type: string; balls: BallEvent[] }>(
        replayWs,
        (m) => m.type === 'replay',
      );
      const replay = await replayPromise;
      replayWs.close();
      const replayedBall = replay.balls.find((b) => b.seq === ballMsg.ball.seq);
      expect(replayedBall?.ai_commentary).toBe(aiLine);
    });

    it('keeps the template commentary and leaves ai_commentary null when Gemini times out', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { ballSimulator } = await import('../server/simulator/ballSimulator.ts');

      mockCreateInteraction.mockImplementationOnce(() => new Promise(() => {}));

      const triggerResult = await ballSimulator.triggerNextBall('demo', {
        runs: 4,
        extras: 'none',
        extraRuns: 0,
        isWicket: false,
        wicketType: null,
      });
      expect(triggerResult).not.toBeNull();
      const seq = triggerResult!.ball.seq;

      // Wait just past the 4-second commentary timeout.
      await new Promise((resolve) => setTimeout(resolve, 4200));

      const restRes = await request(app).get('/api/matches/demo/balls?since=0');
      expect(restRes.status).toBe(200);
      const savedBall = restRes.body.balls.find((b: BallEvent) => b.seq === seq);
      expect(savedBall).toBeDefined();
      expect(savedBall.commentary.length).toBeGreaterThan(0);
      expect(savedBall.ai_commentary).toBeNull();

      const warnings = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(warnings).not.toContain('fake-step6a-gemini-key-never-log-me');
      warnSpy.mockRestore();
    }, 10_000);
  },
);
