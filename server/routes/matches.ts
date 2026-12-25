import { Router } from 'express';
import { config } from '../config.ts';
import { getBallHistory, getBallsSince } from '../db/ballsRepo.ts';
import { matchExists } from '../db/matchesRepo.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { matchStore } from '../services/matchStore.ts';
import { ballSimulator } from '../simulator/ballSimulator.ts';

export const matchesRouter = Router();

const VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * GET /api/matches
 * Lists all active matches (including the always-live "demo" match) with summary stats.
 */
matchesRouter.get('/matches', (_req, res) => {
  const matches = matchStore.listMatches();
  res.json({
    count: matches.length,
    matches,
  });
});

/**
 * GET /api/matches/:id
 * Returns the full live state for a single match: score, wickets, overs,
 * current batsmen, current bowler, run rate, target (2nd innings), and last 12 balls.
 */
matchesRouter.get('/matches/:id', (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const state = matchStore.getMatchState(matchId);
  if (!state) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  res.json(state);
});

/**
 * GET /api/matches/:id/balls
 *
 * Two modes:
 * 1. With `?since=<seq>`: returns `{ balls: [...] }` containing every ball with
 *    `seq > since`, oldest first, capped at 5000 (read from PostgreSQL so replay works
 *    even across server restarts).
 * 2. Without `since`: returns the last 50 balls (or `?limit=<n>` up to maxBallHistory).
 */
matchesRouter.get('/matches/:id/balls', async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const rawSince = req.query.since;
  if (rawSince !== undefined && rawSince !== '') {
    if (typeof rawSince !== 'string' || !/^\d+$/.test(rawSince)) {
      res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      return;
    }
    const sinceSeq = Number.parseInt(rawSince, 10);
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0) {
      res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      return;
    }

    try {
      const existsInMemory = Boolean(matchStore.getRecord(matchId));
      if (!existsInMemory && !(await matchExists(matchId))) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }

      const balls = await getBallsSince(matchId, sinceSeq, config.maxBallsSinceLimit);
      res.json({ balls });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[matches] Failed to fetch balls since ${sinceSeq} for "${matchId}":`, message);
      res.status(500).json({ error: 'Failed to load balls.' });
      return;
    }
  }

  let limit = 50;
  const rawLimit = req.query.limit;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
      res.status(400).json({ error: 'Query parameter "limit" must be a positive integer.' });
      return;
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1) {
      res.status(400).json({ error: 'Query parameter "limit" must be at least 1.' });
      return;
    }
    limit = Math.min(parsed, config.maxBallHistory);
  }

  const balls = matchStore.getRecentBalls(matchId, limit);
  if (balls === null) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  res.json({
    matchId,
    limit,
    count: balls.length,
    order: 'newest_first',
    balls,
  });
});

/**
 * GET /api/matches/:id/history?limit=100&before=<sequence>
 * Returns older balls directly from PostgreSQL for pagination (newest first).
 * - `limit`: default 100, minimum 1, capped at 200.
 * - `before`: optional sequence cursor; returns only balls with sequence < before.
 */
matchesRouter.get('/matches/:id/history', async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  let limit = 100;
  const rawLimit = req.query.limit;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
      res.status(400).json({ error: 'Query parameter "limit" must be a positive integer.' });
      return;
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1) {
      res.status(400).json({ error: 'Query parameter "limit" must be at least 1.' });
      return;
    }
    limit = Math.min(parsed, 200);
  }

  let before: number | undefined;
  const rawBefore = req.query.before;
  if (rawBefore !== undefined && rawBefore !== '') {
    if (typeof rawBefore !== 'string' || !/^\d+$/.test(rawBefore)) {
      res.status(400).json({ error: 'Query parameter "before" must be a positive integer sequence.' });
      return;
    }
    const parsedBefore = Number.parseInt(rawBefore, 10);
    if (parsedBefore < 1) {
      res.status(400).json({ error: 'Query parameter "before" must be at least 1.' });
      return;
    }
    before = parsedBefore;
  }

  try {
    const existsInMemory = Boolean(matchStore.getRecord(matchId));
    if (!existsInMemory && !(await matchExists(matchId))) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }

    const balls = await getBallHistory(matchId, limit, before);
    const nextBefore = balls.length === limit ? balls[balls.length - 1].seq : null;

    res.json({
      matchId,
      limit,
      before: before ?? null,
      nextBefore,
      count: balls.length,
      order: 'newest_first',
      balls,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[matches] Failed to load history for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to load match history.' });
  }
});

/**
 * POST /api/matches/:id/simulate
 * Admin-only simulator control (401 without valid JWT, 403 for 'fan').
 * Body: { action: "reset" | "next" }
 * - "next": immediately generates and broadcasts one extra ball.
 * - "reset": starts a fresh match while keeping `seq` strictly increasing.
 */
matchesRouter.post('/matches/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const body = req.body as { action?: unknown } | undefined;
  const action = body?.action;
  if (action !== 'next' && action !== 'reset') {
    res.status(400).json({ error: 'Field "action" must be either "next" or "reset".' });
    return;
  }

  try {
    if (action === 'next') {
      const result = await ballSimulator.triggerNextBall(matchId);
      if (!result) {
        res.status(404).json({ error: `Match "${matchId}" not found.` });
        return;
      }
      res.status(200).json({
        action: 'next',
        ball: result.ball,
        state: result.state,
      });
      return;
    }

    const state = await ballSimulator.forceResetMatch(matchId);
    if (!state) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }

    res.status(200).json({
      action: 'reset',
      state,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[matches] Simulator action "${action}" failed for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to execute simulator action.' });
  }
});
