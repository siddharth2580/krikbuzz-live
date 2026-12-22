import { Router } from 'express';
import { config } from '../config.ts';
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
