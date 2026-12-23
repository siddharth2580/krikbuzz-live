import { Router } from 'express';
import { config } from '../config.ts';
import { getBallHistory } from '../db/ballsRepo.ts';
import { matchExists } from '../db/matchesRepo.ts';
import { matchStore } from '../services/matchStore.ts';

export const matchesRouter = Router();

const VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * GET /matches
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
 * GET /matches/:id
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
 * GET /matches/:id/balls?limit=50
 * Returns recent balls for a match (newest first).
 * Validates and clamps `limit` between 1 and MAX_BALL_HISTORY (default 50).
 */
matchesRouter.get('/matches/:id/balls', (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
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
 * GET /matches/:id/history?limit=100&before=<sequence>
 * Returns older balls directly from SQLite for pagination (newest first).
 * - `limit`: default 100, minimum 1, capped at 200.
 * - `before`: optional sequence cursor; returns only balls with sequence < before.
 */
matchesRouter.get('/matches/:id/history', (req, res) => {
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
    if (!existsInMemory && !matchExists(matchId)) {
      res.status(404).json({ error: `Match "${matchId}" not found.` });
      return;
    }

    const balls = getBallHistory(matchId, limit, before);
    // Provide the oldest sequence in this page as a ready-to-use cursor for the next page.
    const nextBefore = balls.length === limit ? balls[balls.length - 1].sequence : null;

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
