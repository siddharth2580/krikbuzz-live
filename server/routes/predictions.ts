import { Router } from 'express';
import { isUniqueViolation } from '../db/connection.ts';
import {
  createPrediction,
  getLeaderboard,
  getUserPredictions,
} from '../db/predictionsRepo.ts';
import { requireAuth } from '../middleware/auth.ts';
import { matchStore } from '../services/matchStore.ts';
import {
  getOpenOverInfo,
  hasOverStarted,
  isValidBucket,
  VALID_BUCKETS,
} from '../services/predictionService.ts';

export const predictionsRouter = Router();

const VALID_MATCH_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * POST /api/matches/:id/predictions
 * Body: { innings: 1 | 2, over: number, bucket: "0-5" | "6-10" | "11+" }
 *
 * Over numbering is 0-based to match `BallEvent.over` (0 = 1st over, 19 = 20th over).
 * Rules:
 * - Requires a valid Bearer JWT (401 otherwise).
 * - Only the upcoming over (no ball bowled in that over yet) can be predicted.
 * - Started or finished overs return 409 "Predictions are locked for this over".
 * - Duplicate prediction by the same fan for the same match/matchNumber/innings/over returns 409.
 */
predictionsRouter.post('/matches/:id/predictions', requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  const body = req.body as {
    innings?: unknown;
    over?: unknown;
    bucket?: unknown;
  } | undefined;

  // Validate bucket strictly against allowed values.
  if (!isValidBucket(body?.bucket)) {
    res.status(400).json({
      error: `Field "bucket" must be one of: ${VALID_BUCKETS.join(', ')}.`,
    });
    return;
  }

  // Validate innings is 1 or 2.
  const innings = body?.innings;
  if (innings !== 1 && innings !== 2) {
    res.status(400).json({ error: 'Field "innings" must be 1 or 2.' });
    return;
  }

  // Validate 0-based over index is within match bounds (0..totalOvers - 1).
  const over = body?.over;
  if (
    typeof over !== 'number' ||
    !Number.isInteger(over) ||
    over < 0 ||
    over >= record.totalOvers
  ) {
    res.status(400).json({
      error: `Field "over" must be an integer between 0 and ${record.totalOvers - 1}.`,
    });
    return;
  }

  // Previous innings overs are permanently locked.
  if (innings < record.innings) {
    res.status(409).json({ error: 'Predictions are locked for this over' });
    return;
  }

  // Future innings cannot be predicted before they begin.
  if (innings > record.innings) {
    res.status(400).json({
      error: 'Only the upcoming over in the current innings can be predicted.',
    });
    return;
  }

  // Lock immediately once ANY ball (including wide/no-ball) of this over exists.
  if (hasOverStarted(record, innings, over)) {
    res.status(409).json({ error: 'Predictions are locked for this over' });
    return;
  }

  const { openOver } = getOpenOverInfo(record);
  if (openOver === null) {
    res.status(409).json({ error: 'Predictions are locked for this over' });
    return;
  }

  // Prevent skipping ahead beyond the immediately upcoming over.
  if (over !== openOver) {
    res.status(400).json({
      error: `Only the upcoming over (over ${openOver}) can be predicted.`,
    });
    return;
  }

  try {
    const prediction = await createPrediction({
      userId: req.user!.id,
      matchId: record.id,
      matchNumber: record.matchNumber,
      innings,
      over,
      bucket: body.bucket,
    });
    res.status(201).json(prediction);
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'You have already predicted this over.' });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('[predictions] Failed to save prediction:', message);
    res.status(500).json({ error: 'Failed to save prediction.' });
  }
});

/**
 * GET /api/matches/:id/predictions/me
 * Returns the logged-in user's predictions for the current match instance,
 * plus the currently open 0-based over and lock state.
 */
predictionsRouter.get('/matches/:id/predictions/me', requireAuth, async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  try {
    const openInfo = getOpenOverInfo(record);
    const predictions = await getUserPredictions(req.user!.id, record.id, record.matchNumber);

    res.json({
      matchId: record.id,
      matchNumber: openInfo.matchNumber,
      innings: openInfo.innings,
      openOver: openInfo.openOver,
      state: openInfo.state,
      predictions,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[predictions] Failed to load predictions for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to load predictions.' });
  }
});

/**
 * GET /api/matches/:id/leaderboard
 * Public top-20 fan leaderboard.
 * - Default scope: current match instance (`match_id` + `match_number`).
 * - `?scope=all`: cumulative points across all looping matches for this `matchId`.
 * - Never exposes user email addresses or password hashes.
 */
predictionsRouter.get('/matches/:id/leaderboard', async (req, res) => {
  const matchId = req.params.id;
  if (!VALID_MATCH_ID.test(matchId)) {
    res.status(400).json({ error: 'Invalid match ID format.' });
    return;
  }

  const record = matchStore.getRecord(matchId);
  if (!record) {
    res.status(404).json({ error: `Match "${matchId}" not found.` });
    return;
  }

  const scopeParam = req.query.scope;
  const scope: 'match' | 'all' = scopeParam === 'all' ? 'all' : 'match';

  try {
    const leaderboard = await getLeaderboard(record.id, record.matchNumber, scope);
    res.json({
      matchId: record.id,
      matchNumber: record.matchNumber,
      scope,
      leaderboard,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[predictions] Failed to load leaderboard for "${matchId}":`, message);
    res.status(500).json({ error: 'Failed to load leaderboard.' });
  }
});
