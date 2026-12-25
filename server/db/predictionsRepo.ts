import crypto from 'node:crypto';
import { query, withTransaction } from './connection.ts';
import type {
  LeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
  PredictionStatus,
  ScoredPredictionEvent,
} from '../types.ts';
import { evaluatePrediction, getRunsBucket } from '../services/predictionService.ts';

interface PredictionRow {
  id: string;
  user_id: string;
  match_id: string;
  match_number: number;
  innings: number;
  over_number: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points: number;
  created_at: string;
}

interface PendingPredictionRow {
  id: string;
  user_id: string;
  bucket: PredictionBucket;
  over_number: number;
}

interface LeaderboardRow {
  user_id: string;
  name: string;
  points: string | number;
  predictions_count: string | number;
  correct_count: string | number;
}

function mapRow(row: PredictionRow): PredictionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    matchId: row.match_id,
    matchNumber: Number(row.match_number),
    innings: Number(row.innings) === 2 ? 2 : 1,
    over: Number(row.over_number),
    bucket: row.bucket,
    status: row.status,
    points: Number(row.points),
    createdAt: row.created_at,
  };
}

/**
 * Inserts a new pending prediction using parameterized SQL (`$1..$8`).
 * PostgreSQL's `UNIQUE(user_id, match_id, match_number, innings, over_number)` constraint
 * guarantees at most one prediction per fan per over even under concurrent requests.
 */
export async function createPrediction(params: {
  userId: string;
  matchId: string;
  matchNumber: number;
  innings: 1 | 2;
  /** Zero-based over index matching BallEvent.over (0 = 1st over). */
  over: number;
  bucket: PredictionBucket;
  createdAt?: string;
}): Promise<PredictionRecord> {
  const id = crypto.randomUUID();
  const createdAt = params.createdAt ?? new Date().toISOString();

  await query(
    `INSERT INTO predictions (
       id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 0, $8)`,
    [
      id,
      params.userId,
      params.matchId,
      params.matchNumber,
      params.innings,
      params.over,
      params.bucket,
      createdAt,
    ],
  );

  return {
    id,
    userId: params.userId,
    matchId: params.matchId,
    matchNumber: params.matchNumber,
    innings: params.innings,
    over: params.over,
    bucket: params.bucket,
    status: 'pending',
    points: 0,
    createdAt,
  };
}

/**
 * Returns all predictions placed by a specific user for the current match instance,
 * newest over first so the UI highlights the current/latest outcome cleanly.
 */
export async function getUserPredictions(
  userId: string,
  matchId: string,
  matchNumber: number,
): Promise<PredictionRecord[]> {
  const result = await query<PredictionRow>(
    `SELECT
       id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
     FROM predictions
     WHERE user_id = $1 AND match_id = $2 AND match_number = $3
     ORDER BY innings DESC, over_number DESC, created_at DESC`,
    [userId, matchId, matchNumber],
  );

  return result.rows.map(mapRow);
}

/**
 * Scores every `pending` prediction for a completed over inside a single atomic
 * PostgreSQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK` on a dedicated `PoolClient`).
 *
 * Guarantees:
 * - `FOR UPDATE` row locking prevents two concurrent scoring calls from double-scoring.
 * - Only rows with `status = 'pending'` are updated, so re-running is a strict no-op.
 * - Uses total runs INCLUDING extras (wides, no-balls, byes) to pick the winning bucket.
 * - Exact bucket = 10 pts (`won`), adjacent bucket = 3 pts (`near`), otherwise 0 pts (`lost`).
 */
export async function scoreOverPredictionsTransaction(
  matchId: string,
  matchNumber: number,
  innings: 1 | 2,
  overNumber: number,
  actualTotalRuns: number,
): Promise<ScoredPredictionEvent[]> {
  const actualBucket = getRunsBucket(actualTotalRuns);

  return withTransaction(async (client) => {
    const pendingResult = await client.query<PendingPredictionRow>(
      `SELECT id, user_id, bucket, over_number
       FROM predictions
       WHERE match_id = $1
         AND match_number = $2
         AND innings = $3
         AND over_number = $4
         AND status = 'pending'
       FOR UPDATE`,
      [matchId, matchNumber, innings, overNumber],
    );

    if (pendingResult.rows.length === 0) {
      return [];
    }

    const results: ScoredPredictionEvent[] = [];
    for (const row of pendingResult.rows) {
      const { status, points } = evaluatePrediction(row.bucket, actualBucket);
      const updateResult = await client.query(
        `UPDATE predictions
         SET status = $1, points = $2
         WHERE id = $3 AND status = 'pending'`,
        [status, points, row.id],
      );
      if (updateResult.rowCount && updateResult.rowCount > 0) {
        results.push({
          userId: row.user_id,
          over: Number(row.over_number),
          points,
          status,
        });
      }
    }
    return results;
  });
}

/**
 * Returns the top 20 fans on the leaderboard.
 *
 * Tie-break order:
 * 1. Total points DESC
 * 2. Exact correct predictions (`correct_count`) DESC
 * 3. Earlier first prediction timestamp (`MIN(created_at)`) ASC
 *
 * Privacy guarantee: NEVER selects or returns `email` or `password_hash`.
 * Note: PostgreSQL returns `SUM`/`COUNT` as strings, so every numeric aggregate is cast with `Number(...)`.
 */
export async function getLeaderboard(
  matchId: string,
  matchNumber: number,
  scope: 'match' | 'all' = 'match',
): Promise<LeaderboardEntry[]> {
  const result =
    scope === 'all'
      ? await query<LeaderboardRow>(
          `SELECT
             p.user_id AS user_id,
             u.name AS name,
             COALESCE(SUM(p.points), 0) AS points,
             COUNT(p.id) AS predictions_count,
             SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correct_count
           FROM predictions p
           INNER JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1
             AND p.status <> 'pending'
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, correct_count DESC, MIN(p.created_at) ASC
           LIMIT 20`,
          [matchId],
        )
      : await query<LeaderboardRow>(
          `SELECT
             p.user_id AS user_id,
             u.name AS name,
             COALESCE(SUM(p.points), 0) AS points,
             COUNT(p.id) AS predictions_count,
             SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correct_count
           FROM predictions p
           INNER JOIN users u ON u.id = p.user_id
           WHERE p.match_id = $1
             AND p.match_number = $2
             AND p.status <> 'pending'
           GROUP BY p.user_id, u.name
           ORDER BY points DESC, correct_count DESC, MIN(p.created_at) ASC
           LIMIT 20`,
          [matchId, matchNumber],
        );

  return result.rows.map((row, index) => ({
    rank: index + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    predictionsCount: Number(row.predictions_count),
    correctCount: Number(row.correct_count),
  }));
}
