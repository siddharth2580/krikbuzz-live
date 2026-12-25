import type { InternalMatchRecord } from '../services/matchStore.ts';
import type { BowlerState, InningsSummary, MatchState, TeamInfo } from '../types.ts';
import type { BatsmanState } from '../types.ts';
import { query } from './connection.ts';

/** Raw row shape returned from the `matches` table in PostgreSQL. */
interface MatchRow {
  id: string;
  match_number: number;
  title: string;
  status: string;
  innings: number;
  created_at: string;
  updated_at: string;
  state_json: string | null;
}

/**
 * JSON-serializable snapshot of InternalMatchRecord without `balls`
 * (balls live in their own indexed table) and with `bowlerStats` stored as an array.
 */
interface SerializedMatchState {
  id: string;
  matchNumber: number;
  title: string;
  format: 'T20';
  venue: string;
  status: MatchState['status'];
  totalOvers: number;
  innings: 1 | 2;
  teamA: TeamInfo;
  teamB: TeamInfo;
  battingTeam: TeamInfo;
  bowlingTeam: TeamInfo;
  score: number;
  wickets: number;
  legalBalls: number;
  nextBatterIndex: number;
  currentBowlerIndex: number;
  striker: BatsmanState;
  nonStriker: BatsmanState;
  bowlerStats: Array<[string, BowlerState]>;
  currentBowlerName: string;
  target: number | null;
  firstInnings: InningsSummary | null;
  lastResult: string | null;
  ballSequence: number;
  updatedAt: string;
}

/**
 * Serializes the live match record into a plain JSON string safe for PostgreSQL storage.
 */
function serializeMatchState(record: InternalMatchRecord): string {
  const payload: SerializedMatchState = {
    id: record.id,
    matchNumber: record.matchNumber,
    title: record.title,
    format: record.format,
    venue: record.venue,
    status: record.status,
    totalOvers: record.totalOvers,
    innings: record.innings,
    teamA: record.teamA,
    teamB: record.teamB,
    battingTeam: record.battingTeam,
    bowlingTeam: record.bowlingTeam,
    score: record.score,
    wickets: record.wickets,
    legalBalls: record.legalBalls,
    nextBatterIndex: record.nextBatterIndex,
    currentBowlerIndex: record.currentBowlerIndex,
    striker: record.striker,
    nonStriker: record.nonStriker,
    bowlerStats: Array.from(record.bowlerStats.entries()),
    currentBowlerName: record.currentBowlerName,
    target: record.target,
    firstInnings: record.firstInnings,
    lastResult: record.lastResult,
    ballSequence: record.ballSequence,
    updatedAt: record.updatedAt,
  };

  return JSON.stringify(payload);
}

/**
 * Basic structural guard so corrupt or partial JSON safely triggers a fresh match fallback.
 */
function isValidSerializedState(value: unknown): value is SerializedMatchState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SerializedMatchState>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.matchNumber === 'number' &&
    typeof candidate.score === 'number' &&
    typeof candidate.wickets === 'number' &&
    typeof candidate.legalBalls === 'number' &&
    typeof candidate.ballSequence === 'number' &&
    (candidate.innings === 1 || candidate.innings === 2) &&
    typeof candidate.currentBowlerName === 'string' &&
    Array.isArray(candidate.bowlerStats) &&
    Boolean(candidate.teamA?.players?.length) &&
    Boolean(candidate.teamB?.players?.length) &&
    Boolean(candidate.battingTeam?.players?.length) &&
    Boolean(candidate.bowlingTeam?.bowlers?.length) &&
    Boolean(candidate.striker?.name) &&
    Boolean(candidate.nonStriker?.name)
  );
}

/**
 * Inserts or updates a match row along with its latest live state snapshot.
 * Preserves the original `created_at` timestamp when updating an existing row.
 */
export async function upsertMatch(record: InternalMatchRecord): Promise<void> {
  const stateJson = serializeMatchState(record);
  const timestamp = record.updatedAt || new Date().toISOString();

  await query(
    `INSERT INTO matches (id, match_number, title, status, innings, created_at, updated_at, state_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       match_number = EXCLUDED.match_number,
       title = EXCLUDED.title,
       status = EXCLUDED.status,
       innings = EXCLUDED.innings,
       updated_at = EXCLUDED.updated_at,
       state_json = EXCLUDED.state_json`,
    [
      record.id,
      record.matchNumber,
      record.title,
      record.status,
      record.innings,
      timestamp,
      timestamp,
      stateJson,
    ],
  );
}

/**
 * Checks whether a match ID exists in PostgreSQL (used by history/chat endpoints).
 */
export async function matchExists(matchId: string): Promise<boolean> {
  const result = await query<{ id: string }>(
    'SELECT id FROM matches WHERE id = $1',
    [matchId],
  );
  return result.rowCount !== null && result.rowCount > 0;
}

/**
 * Loads the persisted match record (without `balls`) so the simulator can resume
 * seamlessly after a server restart. Returns null if no saved match exists.
 */
export async function loadMatchRecord(
  matchId: string,
): Promise<Omit<InternalMatchRecord, 'balls'> | null> {
  const result = await query<MatchRow>(
    `SELECT id, match_number, title, status, innings, created_at, updated_at, state_json
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  const row = result.rows[0];
  if (!row || !row.state_json) {
    return null;
  }

  const parsed: unknown = JSON.parse(row.state_json);
  if (!isValidSerializedState(parsed)) {
    throw new Error(`Saved state_json for match "${matchId}" failed validation.`);
  }

  return {
    ...parsed,
    bowlerStats: new Map<string, BowlerState>(parsed.bowlerStats),
  };
}
