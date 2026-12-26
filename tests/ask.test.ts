import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchFacts } from '../server/db/matchFactsRepo.ts';
import { setupPgTestSchema, type TestSchemaHandle } from './helpers/pgTestDb.ts';

/**
 * Mock `@google/genai` so tests never make external network requests and can
 * deterministically test grounded answers, invented-number replacement, and timeouts.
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

process.env.JWT_SECRET = 'test-step6b-jwt-secret-key-at-least-32-bytes';
process.env.GEMINI_API_KEY = 'fake-step6b-gemini-key-never-log-me';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
process.env.DEMO_BALL_INTERVAL_MS = '60000';

const hasPgTestUrl = Boolean(
  (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim(),
);

const SAMPLE_FACTS: MatchFacts = {
  matchTitle: 'India vs Australia',
  status: 'live',
  battingTeam: 'India',
  bowlingTeam: 'Australia',
  innings: 1,
  target: null,
  score: 42,
  wickets: 2,
  overs: '3.2',
  runRate: '12.60',
  fours: 4,
  sixes: 2,
  extras: 3,
  topScorers: [{ name: 'Virat Kohli', runs: 24, balls: 11 }],
  bestBowler: { name: 'Pat Cummins', wickets: 1, runsConceded: 14 },
  last6Balls: [
    {
      over: '2.3',
      batsman: 'Virat Kohli',
      bowler: 'Pat Cummins',
      runs: 4,
      extras: 'none',
      extraRuns: 0,
      wicket: false,
      wicketType: null,
    },
  ],
  recentWickets: [
    {
      over: '2.1',
      batsman: 'Rohit Sharma',
      bowler: 'Pat Cummins',
      wicketType: 'caught',
    },
  ],
};

function makeFanToken(userId = 'fan-user-6b'): string {
  return jwt.sign(
    { sub: userId, email: 'fan6b@example.com', name: 'Test Fan', role: 'fan' },
    process.env.JWT_SECRET!,
    { algorithm: 'HS256', expiresIn: '1h' },
  );
}

describe('Step 6B number guardrail (unit)', () => {
  it('extracts integers, decimals, and comma-formatted numbers accurately', async () => {
    const { extractNumbers } = await import('../server/services/askGuardrail.ts');
    expect(extractNumbers('India are 42/2 in 3.2 overs (RR 12.60) with 1,200 fans.')).toEqual([
      '42',
      '2',
      '3.2',
      '12.60',
      '1200',
    ]);
  });

  it('allows answers whose numbers come from facts or question, and replaces invented numbers', async () => {
    const { UNVERIFIED_ANSWER_FALLBACK, verifyAnswerNumbers } = await import(
      '../server/services/askGuardrail.ts'
    );

    const valid = verifyAnswerNumbers(
      'India are 42/2 after 3.2 overs at a run rate of 12.60, with Virat Kohli on 24 off 11 balls.',
      SAMPLE_FACTS,
      'What is the score?',
    );
    expect(valid.verified).toBe(true);
    expect(valid.safeAnswer).toContain('42/2');

    const questionNumberAllowed = verifyAnswerNumbers(
      'In the last 6 balls shown, total extras for the innings are 3.',
      SAMPLE_FACTS,
      'How many extras in the last 6 balls?',
    );
    expect(questionNumberAllowed.verified).toBe(true);

    const invented = verifyAnswerNumbers(
      'Virat Kohli scored 24 off 11 balls with a strike rate of 218.18.',
      SAMPLE_FACTS,
      'Who is the top scorer?',
    );
    expect(invented.verified).toBe(false);
    expect(invented.unverifiedNumbers).toContain('218.18');
    expect(invented.safeAnswer).toBe(UNVERIFIED_ANSWER_FALLBACK);

    // Whole integer "4" is allowed (fours=4), but "99" is not and triggers replacement.
    const substringTrap = verifyAnswerNumbers(
      'India have hit 99 runs.',
      SAMPLE_FACTS,
      'How many runs?',
    );
    expect(substringTrap.verified).toBe(false);
    expect(substringTrap.safeAnswer).toBe(UNVERIFIED_ANSWER_FALLBACK);

    // Word-only fallback answers pass untouched.
    const noNumber = verifyAnswerNumbers(
      "I don't have that information in this match's data.",
      SAMPLE_FACTS,
      'What is the weather?',
    );
    expect(noNumber.verified).toBe(true);
  });
});

describe('Step 6B rate limiter (unit)', () => {
  beforeEach(async () => {
    const { resetAskRateLimiter } = await import('../server/services/askRateLimiter.ts');
    resetAskRateLimiter();
  });

  it('allows 5 questions per 60-second window per user and blocks the 6th', async () => {
    const { checkAndConsumeAskRateLimit } = await import('../server/services/askRateLimiter.ts');
    const base = 1_700_000_000_000;

    for (let i = 0; i < 5; i += 1) {
      expect(checkAndConsumeAskRateLimit('u1', base + i * 1000).allowed).toBe(true);
    }

    const blocked = checkAndConsumeAskRateLimit('u1', base + 10_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(50);

    // Separate user is unaffected.
    expect(checkAndConsumeAskRateLimit('u2', base + 10_000).allowed).toBe(true);

    // Once the oldest timestamp ages past 60s, user can ask again.
    expect(checkAndConsumeAskRateLimit('u1', base + 60_001).allowed).toBe(true);
  });
});

describe('Step 6B Ask the Match service & route (mocked Gemini & facts repo)', () => {
  let app: ReturnType<typeof import('../server/app.ts')['createApiApp']>;
  let factsSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const matchFactsRepo = await import('../server/db/matchFactsRepo.ts');
    factsSpy = vi.spyOn(matchFactsRepo, 'getMatchFactsFromDb').mockResolvedValue(SAMPLE_FACTS);

    const { createApiApp, attachFinalErrorHandlers } = await import('../server/app.ts');
    app = createApiApp();
    attachFinalErrorHandlers(app);
  });

  beforeEach(async () => {
    vi.useRealTimers();
    mockCreateInteraction.mockReset();
    factsSpy.mockReset();
    factsSpy.mockResolvedValue(SAMPLE_FACTS);
    const { resetAskRateLimiter } = await import('../server/services/askRateLimiter.ts');
    const { resetAskClientCache } = await import('../server/services/askService.ts');
    resetAskRateLimiter();
    resetAskClientCache();
  });

  afterAll(() => {
    factsSpy.mockRestore();
  });

  it('returns 401 without a Bearer token', async () => {
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who is the top scorer?' });
    expect(res.status).toBe(401);
    expect(mockCreateInteraction).not.toHaveBeenCalled();
  });

  it('returns 400 for invalid question lengths (under 3 chars, whitespace, over 200 chars, non-string)', async () => {
    const token = makeFanToken();
    for (const payload of [
      { question: 'hi' },
      { question: '   ' },
      { question: 'a'.repeat(201) },
      { question: 12345 },
      {},
    ]) {
      const res = await request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${token}`)
        .send(payload);
      expect(res.status).toBe(400);
    }
    expect(mockCreateInteraction).not.toHaveBeenCalled();
  });

  it('answers strictly from facts with temperature 0 and returns { answer }', async () => {
    mockCreateInteraction.mockResolvedValueOnce({
      output_text: 'Virat Kohli is the top scorer with 24 runs off 11 balls.',
    });

    const token = makeFanToken('fan-facts');
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Who is the top scorer?' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      answer: 'Virat Kohli is the top scorer with 24 runs off 11 balls.',
    });

    expect(mockCreateInteraction).toHaveBeenCalledTimes(1);
    const callArgs = mockCreateInteraction.mock.calls[0][0] as {
      model: string;
      input: string;
      system_instruction: string;
      generation_config: { temperature: number };
      store: boolean;
    };
    expect(callArgs.model).toBe('gemini-2.5-flash');
    expect(callArgs.generation_config.temperature).toBe(0);
    expect(callArgs.store).toBe(false);
    expect(callArgs.system_instruction).toContain(
      "I don't have that information in this match's data.",
    );

    const parsedInput = JSON.parse(callArgs.input) as { facts: MatchFacts; question: string };
    expect(parsedInput.facts).toEqual(SAMPLE_FACTS);
    expect(parsedInput.question).toBe('Who is the top scorer?');
  });

  it('returns the exact missing-data message for unsupported questions', async () => {
    const missingText = "I don't have that information in this match's data.";
    mockCreateInteraction.mockResolvedValueOnce({ output_text: missingText });

    const token = makeFanToken('fan-unsupported');
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Who won the toss in this match?' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ answer: missingText });
  });

  it('replaces an invented number via guardrail with "I can\'t verify that from the match data."', async () => {
    mockCreateInteraction.mockResolvedValueOnce({
      output_text: 'Virat Kohli has scored 58 runs in this match.',
    });

    const token = makeFanToken('fan-guardrail');
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'How many runs has Virat Kohli scored?' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      answer: "I can't verify that from the match data.",
    });
  });

  it('returns 429 on the 6th question within 1 minute for the same user', async () => {
    mockCreateInteraction.mockResolvedValue({
      output_text: 'There are 2 sixes so far.',
    });

    const token = makeFanToken('fan-ratelimit');
    for (let i = 1; i <= 5; i += 1) {
      const ok = await request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${token}`)
        .send({ question: `How many sixes so far (${i})?` });
      expect(ok.status).toBe(200);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'How many sixes so far (6)?' });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();
    expect(typeof sixth.body.retryAfterSeconds).toBe('number');
    expect(mockCreateInteraction).toHaveBeenCalledTimes(5);
  });

  it('returns 503 when Gemini times out after 6 seconds and never logs the API key', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ASK_TIMEOUT_MS, answerMatchQuestion, AskServiceUnavailableError } = await import(
      '../server/services/askService.ts'
    );

    mockCreateInteraction.mockImplementationOnce(() => new Promise(() => {}));

    const promise = answerMatchQuestion(SAMPLE_FACTS, 'What is the run rate?');
    const rejectionExpectation = expect(promise).rejects.toBeInstanceOf(
      AskServiceUnavailableError,
    );

    await vi.advanceTimersByTimeAsync(ASK_TIMEOUT_MS + 50);
    await rejectionExpectation;

    const warnings = warnSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(warnings).not.toContain('fake-step6b-gemini-key-never-log-me');
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it('returns 503 with a friendly error when Gemini throws via the REST endpoint', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockCreateInteraction.mockRejectedValueOnce(new Error('Upstream Gemini failure'));

    const token = makeFanToken('fan-503');
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the run rate?' });

    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/unavailable/i);
    warnSpy.mockRestore();
  });
});

describe.skipIf(!hasPgTestUrl)('Step 6B PostgreSQL SQL facts integration', () => {
  let testSchema: TestSchemaHandle | null = null;
  let closeDbFn: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    testSchema = await setupPgTestSchema('step6b');

    const { runMigrations } = await import('../server/db/migrations.ts');
    const { closeDb } = await import('../server/db/connection.ts');
    const { createMatchRecord, matchStore } = await import('../server/services/matchStore.ts');
    const { INDIA, AUSTRALIA, DEMO_VENUE } = await import('../server/data/teams.ts');

    closeDbFn = closeDb;
    await runMigrations();
    await matchStore.setMatch(createMatchRecord('demo', INDIA, AUSTRALIA, DEMO_VENUE, 1));
  });

  afterAll(async () => {
    await closeDbFn?.();
    await testSchema?.cleanup();
  });

  it('computes score, wickets, overs, run rate, boundaries, extras, top scorer, and best bowler via SQL', async () => {
    const { ballSimulator } = await import('../server/simulator/ballSimulator.ts');
    const { getMatchFactsFromDb } = await import('../server/db/matchFactsRepo.ts');

    await ballSimulator.triggerNextBall('demo', {
      runs: 6,
      extras: 'none',
      extraRuns: 0,
      isWicket: false,
      wicketType: null,
    });
    await ballSimulator.triggerNextBall('demo', {
      runs: 4,
      extras: 'none',
      extraRuns: 0,
      isWicket: false,
      wicketType: null,
    });
    await ballSimulator.triggerNextBall('demo', {
      runs: 0,
      extras: 'wide',
      extraRuns: 1,
      isWicket: false,
      wicketType: null,
    });
    await ballSimulator.triggerNextBall('demo', {
      runs: 0,
      extras: 'none',
      extraRuns: 0,
      isWicket: true,
      wicketType: 'bowled',
    });

    const facts = await getMatchFactsFromDb('demo');
    expect(facts).not.toBeNull();
    expect(facts!.score).toBe(11);
    expect(facts!.wickets).toBe(1);
    expect(facts!.overs).toBe('0.3');
    expect(facts!.runRate).toBe('22.00');
    expect(facts!.fours).toBe(1);
    expect(facts!.sixes).toBe(1);
    expect(facts!.extras).toBe(1);
    expect(facts!.topScorers[0].runs).toBe(10);
    expect(facts!.topScorers[0].balls).toBe(3);
    expect(facts!.bestBowler?.wickets).toBe(1);
    expect(facts!.bestBowler?.runsConceded).toBe(11);
    expect(facts!.last6Balls).toHaveLength(4);
    expect(facts!.recentWickets).toHaveLength(1);
  });
});
