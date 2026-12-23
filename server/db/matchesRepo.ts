import type Database from 'better-sqlite3';
import type { InternalMatchRecord } from '../services/matchStore.ts';
import type { BatsmanState, BowlerState, InningsSummary, MatchState, TeamInfo } from '../types.ts';
import { getDb } from './connection.ts';

/** Raw row shape returned from the `matches` table. */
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
 * Lazily compiled prepared statements for the `matches` table.
 */
let cachedDb: Database.Database | null = null;
let upsertMatchStmt: Database.Statement<
  [string, number, string, string, number, string, string, string]
> | null = null;
let selectMatchByIdStmt: Database.Statement<[string], MatchRow> | null = null;
let existsMatchByIdStmt: Database.Statement<[string], { id: string }> | null = null;

function getStatements() {
  const db = getDb();
  if (cachedDb !== db || !upsertMatchStmt || !selectMatchByIdStmt || !existsMatchByIdStmt) {
    cachedDb = db;
    // Preserve the original created_at timestamp when updating an existing match row.
    upsertMatchStmt = db.prepare<
      [string, number, string, string, number, string, string, string]
    >(`
      INSERT INTO matches (id, match_number, title, status, innings, created_at, updated_at, state_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        match_number = excluded.match_number,
        title = excluded.title,
        status = excluded.status,
        innings = excluded.innings,
        updated_at = excluded.updated_at,
        state_json = excluded.state_json
    `);
    selectMatchByIdStmt = db.prepare<[string], MatchRow>(
      'SELECT id, match_number, title, status, innings, created_at, updated_at, state_json FROM matches WHERE id = ?',
    );
    existsMatchByIdStmt = db.prepare<[string], { id: string }>(
      'SELECT id FROM matches WHERE id = ?',
    );
  }
  return { upsertMatchStmt, selectMatchByIdStmt, existsMatchByIdStmt };
}

/**
 * Serializes the live match record into a plain JSON object safe for SQLite storage.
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
 */
export function upsertMatch(record: InternalMatchRecord): void {
  const { upsertMatchStmt } = getStatements();
  const stateJson = serializeMatchState(record);
  const timestamp = record.updatedAt || new Date().toISOString();

  upsertMatchStmt.run(
    record.id,
    record.matchNumber,
    record.title,
    record.status,
    record.innings,
    timestamp,
    timestamp,
    stateJson,
  );
}

/**
 * Checks whether a match ID exists in SQLite (used by the history endpoint).
 */
export function matchExists(matchId: string): boolean {
  const { existsMatchByIdStmt } = getStatements();
  return Boolean(existsMatchByIdStmt.get(matchId));
}

/**
 * Loads the persisted match record (without `balls`) so the simulator can resume
 * seamlessly after a server restart. Returns null if no saved match exists or JSON is invalid.
 */
export function loadMatchRecord(matchId: string): Omit<InternalMatchRecord, 'balls'> | null {
  const { selectMatchByIdStmt } = getStatements();
  const row = selectMatchByIdStmt.get(matchId);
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
