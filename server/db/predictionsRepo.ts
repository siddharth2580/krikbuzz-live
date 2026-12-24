import crypto from 'node:crypto';
import { getDb } from './connection.ts';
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
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  correctCount: number;
}

function mapRow(row: PredictionRow): PredictionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    matchId: row.match_id,
    matchNumber: row.match_number,
    innings: row.innings === 2 ? 2 : 1,
    over: row.over_number,
    bucket: row.bucket,
    status: row.status,
    points: row.points,
    createdAt: row.created_at,
  };
}

/**
 * Inserts a new pending prediction using parameterized SQL.
 * SQLite's UNIQUE(user_id, match_id, match_number, innings, over_number) constraint
 * guarantees at most one prediction per fan per over even under concurrent requests.
 */
export function createPrediction(params: {
  userId: string;
  matchId: string;
  matchNumber: number;
  innings: 1 | 2;
  /** Zero-based over index matching BallEvent.over (0 = 1st over). */
  over: number;
  bucket: PredictionBucket;
  createdAt?: string;
}): PredictionRecord {
  const db = getDb();
  const id = crypto.randomUUID();
  const createdAt = params.createdAt ?? new Date().toISOString();

  db.prepare(`
    INSERT INTO predictions (
      id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)
  `).run(
    id,
    params.userId,
    params.matchId,
    params.matchNumber,
    params.innings,
    params.over,
    params.bucket,
    createdAt,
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
export function getUserPredictions(
  userId: string,
  matchId: string,
  matchNumber: number,
): PredictionRecord[] {
  const db = getDb();
  const rows = db
    .prepare<[string, string, number], PredictionRow>(`
      SELECT
        id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
      FROM predictions
      WHERE user_id = ? AND match_id = ? AND match_number = ?
      ORDER BY innings DESC, over_number DESC, created_at DESC
    `)
    .all(userId, matchId, matchNumber);

  return rows.map(mapRow);
}

/**
 * Scores every `pending` prediction for a completed over inside a single atomic SQLite transaction.
 *
 * Guarantees:
 * - Only rows with `status = 'pending'` are updated, so calling this twice for the same over
 *   is completely idempotent and never double-scores.
 * - Uses total runs INCLUDING extras (wides, no-balls, byes) to pick the winning bucket.
 * - Exact bucket = 10 pts (`won`), adjacent bucket = 3 pts (`near`), otherwise 0 pts (`lost`).
 */
export function scoreOverPredictionsTransaction(
  matchId: string,
  matchNumber: number,
  innings: 1 | 2,
  overNumber: number,
  actualTotalRuns: number,
): ScoredPredictionEvent[] {
  const db = getDb();
  const actualBucket = getRunsBucket(actualTotalRuns);

  const runScoring = db.transaction((): ScoredPredictionEvent[] => {
    const pendingRows = db
      .prepare<[string, number, number, number], PendingPredictionRow>(`
        SELECT id, user_id, bucket, over_number
        FROM predictions
        WHERE match_id = ?
          AND match_number = ?
          AND innings = ?
          AND over_number = ?
          AND status = 'pending'
      `)
      .all(matchId, matchNumber, innings, overNumber);

    if (pendingRows.length === 0) {
      return [];
    }

    const updateStmt = db.prepare(`
      UPDATE predictions
      SET status = ?, points = ?
      WHERE id = ? AND status = 'pending'
    `);

    const results: ScoredPredictionEvent[] = [];
    for (const row of pendingRows) {
      const { status, points } = evaluatePrediction(row.bucket, actualBucket);
      const info = updateStmt.run(status, points, row.id);
      if (info.changes > 0) {
        results.push({
          userId: row.user_id,
          over: row.over_number,
          points,
          status,
        });
      }
    }
    return results;
  });

  return runScoring();
}

/**
 * Returns the top 20 fans on the leaderboard.
 *
 * Tie-break order:
 * 1. Total points DESC
 * 2. Exact correct predictions (`correctCount`) DESC
 * 3. Earlier first prediction timestamp (`MIN(created_at)`) ASC
 *
 * Privacy guarantee: NEVER selects or returns `email` or `password_hash`.
 * Scope:
 * - `'match'`: current match instance (`match_id` + `match_number`)
 * - `'all'`: cumulative totals across all looping instances of `match_id`
 */
export function getLeaderboard(
  matchId: string,
  matchNumber: number,
  scope: 'match' | 'all' = 'match',
): LeaderboardEntry[] {
  const db = getDb();

  const rows =
    scope === 'all'
      ? db
          .prepare<[string], LeaderboardRow>(`
            SELECT
              p.user_id AS userId,
              u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              COUNT(p.id) AS predictionsCount,
              SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correctCount
            FROM predictions p
            INNER JOIN users u ON u.id = p.user_id
            WHERE p.match_id = ?
              AND p.status != 'pending'
            GROUP BY p.user_id, u.name
            ORDER BY points DESC, correctCount DESC, MIN(p.created_at) ASC
            LIMIT 20
          `)
          .all(matchId)
      : db
          .prepare<[string, number], LeaderboardRow>(`
            SELECT
              p.user_id AS userId,
              u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              COUNT(p.id) AS predictionsCount,
              SUM(CASE WHEN p.status = 'won' THEN 1 ELSE 0 END) AS correctCount
            FROM predictions p
            INNER JOIN users u ON u.id = p.user_id
            WHERE p.match_id = ?
              AND p.match_number = ?
              AND p.status != 'pending'
            GROUP BY p.user_id, u.name
            ORDER BY points DESC, correctCount DESC, MIN(p.created_at) ASC
            LIMIT 20
          `)
          .all(matchId, matchNumber);

  return rows.map((row, index) => ({
    rank: index + 1,
    userId: row.userId,
    name: row.name,
    points: Number(row.points),
    predictionsCount: Number(row.predictionsCount),
    correctCount: Number(row.correctCount),
  }));
}
