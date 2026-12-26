import type { BallEvent, ExtraType, WicketType } from '../types.ts';
import { query } from './connection.ts';

/** Raw row shape returned from the `balls` table in PostgreSQL. */
interface BallRow {
  id: string;
  match_id: string;
  innings: number;
  over: number;
  ball_in_over: number;
  sequence: number;
  batsman: string;
  bowler: string;
  runs: number;
  extras: string;
  extra_runs: number;
  total_runs: number;
  is_legal: number;
  is_wicket: number;
  wicket_type: string | null;
  dismissed_batsman: string | null;
  commentary: string;
  ai_commentary: string | null;
  created_at: string;
}

/**
 * Converts a PostgreSQL row back into the public `BallEvent` shape used by REST & WebSocket APIs.
 * Always exposes `ai_commentary` (string when generated, null otherwise).
 */
function mapBallRow(row: BallRow): BallEvent {
  const seq = Number(row.sequence);
  const over = Number(row.over);
  const ballInOver = Number(row.ball_in_over);
  return {
    id: row.id,
    seq,
    sequence: seq,
    matchId: row.match_id,
    innings: (Number(row.innings) === 2 ? 2 : 1) as 1 | 2,
    over,
    ballInOver,
    overLabel: `${over}.${ballInOver}`,
    batsman: row.batsman,
    bowler: row.bowler,
    runs: Number(row.runs),
    extras: row.extras as ExtraType,
    extraRuns: Number(row.extra_runs),
    totalRuns: Number(row.total_runs),
    isLegalDelivery: Boolean(Number(row.is_legal)),
    isWicket: Boolean(Number(row.is_wicket)),
    wicketType: row.wicket_type as WicketType | null,
    dismissedBatsman: row.dismissed_batsman,
    commentary: row.commentary,
    ai_commentary: row.ai_commentary ?? null,
    timestamp: row.created_at,
  };
}

/**
 * Persists a single simulated delivery to PostgreSQL.
 * `ON CONFLICT DO NOTHING` keeps writes idempotent if a ball ID or `(match_id, sequence)`
 * is ever replayed.
 */
export async function insertBall(ball: BallEvent): Promise<void> {
  await query(
    `INSERT INTO balls (
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, ai_commentary, created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16, $17, $18, $19
     )
     ON CONFLICT DO NOTHING`,
    [
      ball.id,
      ball.matchId,
      ball.innings,
      ball.over,
      ball.ballInOver,
      ball.sequence,
      ball.batsman,
      ball.bowler,
      ball.runs,
      ball.extras,
      ball.extraRuns,
      ball.totalRuns,
      ball.isLegalDelivery ? 1 : 0,
      ball.isWicket ? 1 : 0,
      ball.wicketType,
      ball.dismissedBatsman,
      ball.commentary,
      ball.ai_commentary ?? null,
      ball.timestamp,
    ],
  );
}

/**
 * Saves Gemini-generated commentary on an existing ball row using parameterized SQL.
 * Returns true if the target row was found and updated.
 */
export async function updateBallAiCommentary(
  matchId: string,
  seq: number,
  aiCommentary: string,
): Promise<boolean> {
  const result = await query(
    `UPDATE balls
     SET ai_commentary = $1
     WHERE match_id = $2 AND sequence = $3`,
    [aiCommentary, matchId, seq],
  );
  return Boolean(result.rowCount && result.rowCount > 0);
}

/**
 * Loads the last `limit` balls for a match in chronological order (oldest first).
 * Used on server restart to repopulate the live feed and "last 12 balls" strip.
 */
export async function getLastBallsChronological(
  matchId: string,
  limit: number,
): Promise<BallEvent[]> {
  const result = await query<BallRow>(
    `SELECT
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, ai_commentary, created_at
     FROM balls
     WHERE match_id = $1
     ORDER BY sequence DESC
     LIMIT $2`,
    [matchId, limit],
  );
  return result.rows.reverse().map(mapBallRow);
}

/**
 * Returns paginated ball history (newest first) for `GET /matches/:id/history`.
 * When `beforeSequence` is provided, only balls strictly older than that sequence are returned.
 */
export async function getBallHistory(
  matchId: string,
  limit: number,
  beforeSequence?: number,
): Promise<BallEvent[]> {
  const result =
    beforeSequence !== undefined
      ? await query<BallRow>(
          `SELECT
             id, match_id, innings, over, ball_in_over, sequence,
             batsman, bowler, runs, extras, extra_runs, total_runs,
             is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, ai_commentary, created_at
           FROM balls
           WHERE match_id = $1 AND sequence < $2
           ORDER BY sequence DESC
           LIMIT $3`,
          [matchId, beforeSequence, limit],
        )
      : await query<BallRow>(
          `SELECT
             id, match_id, innings, over, ball_in_over, sequence,
             batsman, bowler, runs, extras, extra_runs, total_runs,
             is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, ai_commentary, created_at
           FROM balls
           WHERE match_id = $1
           ORDER BY sequence DESC
           LIMIT $2`,
          [matchId, limit],
        );

  return result.rows.map(mapBallRow);
}

/**
 * Returns all balls strictly after `sinceSeq` in ascending `seq` order (oldest first).
 * Used by both `GET /api/matches/:id/balls?since=<seq>` and WebSocket replay.
 */
export async function getBallsSince(
  matchId: string,
  sinceSeq: number,
  limit: number,
): Promise<BallEvent[]> {
  const result = await query<BallRow>(
    `SELECT
       id, match_id, innings, over, ball_in_over, sequence,
       batsman, bowler, runs, extras, extra_runs, total_runs,
       is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, ai_commentary, created_at
     FROM balls
     WHERE match_id = $1 AND sequence > $2
     ORDER BY sequence ASC
     LIMIT $3`,
    [matchId, sinceSeq, limit],
  );
  return result.rows.map(mapBallRow);
}

/**
 * Returns the highest ball sequence stored for a match (0 if no balls saved yet).
 */
export async function getMaxBallSequence(matchId: string): Promise<number> {
  const result = await query<{ max_seq: string | number | null }>(
    `SELECT COALESCE(MAX(sequence), 0) AS max_seq
     FROM balls
     WHERE match_id = $1`,
    [matchId],
  );
  const raw = result.rows[0]?.max_seq;
  return raw !== null && raw !== undefined ? Number(raw) : 0;
}
