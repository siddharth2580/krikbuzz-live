import type Database from 'better-sqlite3';
import type { BallEvent, ExtraType, WicketType } from '../types.ts';
import { getDb } from './connection.ts';

/** Raw row shape returned from the `balls` table in SQLite. */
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
  created_at: string;
}

/**
 * Converts a SQLite row back into the public `BallEvent` shape used by REST & WebSocket APIs.
 */
function mapBallRow(row: BallRow): BallEvent {
  return {
    id: row.id,
    seq: row.sequence,
    sequence: row.sequence,
    matchId: row.match_id,
    innings: (row.innings === 2 ? 2 : 1) as 1 | 2,
    over: row.over,
    ballInOver: row.ball_in_over,
    overLabel: `${row.over}.${row.ball_in_over}`,
    batsman: row.batsman,
    bowler: row.bowler,
    runs: row.runs,
    extras: row.extras as ExtraType,
    extraRuns: row.extra_runs,
    totalRuns: row.total_runs,
    isLegalDelivery: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type as WicketType | null,
    dismissedBatsman: row.dismissed_batsman,
    commentary: row.commentary,
    timestamp: row.created_at,
  };
}

/**
 * Lazily compiled prepared statements for the `balls` table.
 * All queries use parameterized placeholders (`?`) — zero SQL string concatenation.
 */
let cachedDb: Database.Database | null = null;
let insertBallStmt: Database.Statement<
  [
    string,
    string,
    number,
    number,
    number,
    number,
    string,
    string,
    number,
    string,
    number,
    number,
    number,
    number,
    string | null,
    string | null,
    string,
    string,
  ]
> | null = null;
let selectLatestBallsStmt: Database.Statement<[string, number], BallRow> | null = null;
let selectBallsBeforeStmt: Database.Statement<[string, number, number], BallRow> | null = null;
let selectBallsSinceStmt: Database.Statement<[string, number, number], BallRow> | null = null;
let selectMaxSequenceStmt: Database.Statement<[string], { max_seq: number | null }> | null = null;

function getStatements() {
  const db = getDb();
  if (
    cachedDb !== db ||
    !insertBallStmt ||
    !selectLatestBallsStmt ||
    !selectBallsBeforeStmt ||
    !selectBallsSinceStmt ||
    !selectMaxSequenceStmt
  ) {
    cachedDb = db;
    // INSERT OR IGNORE keeps writes idempotent if a ball ID is ever replayed.
    insertBallStmt = db.prepare(`
      INSERT OR IGNORE INTO balls (
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    selectLatestBallsStmt = db.prepare<[string, number], BallRow>(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ?
      ORDER BY sequence DESC
      LIMIT ?
    `);

    selectBallsBeforeStmt = db.prepare<[string, number, number], BallRow>(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ? AND sequence < ?
      ORDER BY sequence DESC
      LIMIT ?
    `);

    selectBallsSinceStmt = db.prepare<[string, number, number], BallRow>(`
      SELECT
        id, match_id, innings, over, ball_in_over, sequence,
        batsman, bowler, runs, extras, extra_runs, total_runs,
        is_legal, is_wicket, wicket_type, dismissed_batsman, commentary, created_at
      FROM balls
      WHERE match_id = ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `);

    selectMaxSequenceStmt = db.prepare<[string], { max_seq: number | null }>(`
      SELECT MAX(sequence) AS max_seq
      FROM balls
      WHERE match_id = ?
    `);
  }
  return {
    insertBallStmt,
    selectLatestBallsStmt,
    selectBallsBeforeStmt,
    selectBallsSinceStmt,
    selectMaxSequenceStmt,
  };
}

/**
 * Persists a single simulated delivery to SQLite.
 */
export function insertBall(ball: BallEvent): void {
  const { insertBallStmt } = getStatements();
  insertBallStmt.run(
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
    ball.timestamp,
  );
}

/**
 * Loads the last `limit` balls for a match in chronological order (oldest first).
 * Used on server restart to repopulate the live feed and "last 12 balls" strip.
 */
export function getLastBallsChronological(matchId: string, limit: number): BallEvent[] {
  const { selectLatestBallsStmt } = getStatements();
  const rows = selectLatestBallsStmt.all(matchId, limit);
  return rows.reverse().map(mapBallRow);
}

/**
 * Returns paginated ball history (newest first) for `GET /matches/:id/history`.
 * When `beforeSequence` is provided, only balls strictly older than that sequence are returned.
 */
export function getBallHistory(
  matchId: string,
  limit: number,
  beforeSequence?: number,
): BallEvent[] {
  const { selectLatestBallsStmt, selectBallsBeforeStmt } = getStatements();
  const rows =
    beforeSequence !== undefined
      ? selectBallsBeforeStmt.all(matchId, beforeSequence, limit)
      : selectLatestBallsStmt.all(matchId, limit);
  return rows.map(mapBallRow);
}

/**
 * Returns all balls strictly after `sinceSeq` in ascending `seq` order (oldest first).
 * Used by both `GET /api/matches/:id/balls?since=<seq>` and WebSocket replay.
 */
export function getBallsSince(matchId: string, sinceSeq: number, limit: number): BallEvent[] {
  const { selectBallsSinceStmt } = getStatements();
  const rows = selectBallsSinceStmt.all(matchId, sinceSeq, limit);
  return rows.map(mapBallRow);
}

/**
 * Returns the highest ball sequence stored for a match (0 if no balls saved yet).
 */
export function getMaxBallSequence(matchId: string): number {
  const { selectMaxSequenceStmt } = getStatements();
  const row = selectMaxSequenceStmt.get(matchId);
  return row?.max_seq ?? 0;
}
