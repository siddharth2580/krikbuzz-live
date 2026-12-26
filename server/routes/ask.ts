import { Router } from 'express';
import { getMatchFactsFromDb } from '../db/matchFactsRepo.ts';
import { requireAuth } from '../middleware/auth.ts';
import { checkAndConsumeAskRateLimit } from '../services/askRateLimiter.ts';
import { answerMatchQuestion, AskServiceUnavailableError } from '../services/askService.ts';

export const askRouter = Router();

const VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 200;

/**
 * POST /api/matches/:id/ask
 * Body: { question: string }
 *
 * Pipeline:
 * 1. Require valid Bearer JWT (401 otherwise).
 * 2. Validate match ID format and question length 3..200 chars (400 otherwise).
 * 3. Enforce per-user sliding-window rate limit: max 5 questions per 60 seconds (429).
 * 4. Compute match facts strictly via SQL in PostgreSQL (404 if match not found).
 * 5. Query Gemini with temperature 0, strict grounding prompt, and 6s timeout.
 * 6. Verify every number in the answer against facts/question via `verifyAnswerNumbers`.
 *    Return 503 with a friendly error if Gemini fails or times out.
 */
askRouter.post('/matches/:id/ask', requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const body = req.body as { question?: unknown } | undefined;
  if (!body || typeof body.question !== 'string') {
    res.status(400).json({ error: 'Field "question" must be a string.' });
    return;
  }

  const question = body.question.trim();
  if (question.length < MIN_QUESTION_LENGTH || question.length > MAX_QUESTION_LENGTH) {
    res.status(400).json({
      error: `Question must be between ${MIN_QUESTION_LENGTH} and ${MAX_QUESTION_LENGTH} characters.`,
    });
    return;
  }

  // Enforce rate limit BEFORE querying SQL aggregations or calling Gemini.
  const rateResult = checkAndConsumeAskRateLimit(req.user!.id);
  if (!rateResult.allowed) {
    res.setHeader('Retry-After', String(rateResult.retryAfterSeconds));
    res.status(429).json({
      error: 'Too many questions. Please wait before asking again.',
      retryAfterSeconds: rateResult.retryAfterSeconds,
    });
    return;
  }

  try {
    const facts = await getMatchFactsFromDb(matchId);
    if (!facts) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }

    const { answer } = await answerMatchQuestion(facts, question);
    res.json({ answer });
  } catch (err) {
    if (err instanceof AskServiceUnavailableError) {
      res.status(503).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[ask] Unexpected error for match "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to answer your question.' });
  }
});
