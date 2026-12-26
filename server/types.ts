/**
 * Shared TypeScript types for Krikbuzz Live's backend.
 * Keeping these in one file makes it easy to share contracts with /client in Step 2.
 */

export type ExtraType = 'wide' | 'no-ball' | 'bye' | 'none';

export type WicketType = 'bowled' | 'caught' | 'lbw' | 'run-out' | 'stumped';

export type MatchStatus = 'live' | 'innings_break' | 'completed';

export type UserRole = 'fan' | 'admin';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type PredictionStatus = 'pending' | 'won' | 'near' | 'lost';

export interface PredictionRecord {
  id: string;
  userId: string;
  matchId: string;
  matchNumber: number;
  innings: 1 | 2;
  /** Zero-based over index matching BallEvent.over (0 = 1st over, 19 = 20th over). */
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points: number;
  createdAt: string;
}

export interface ScoredPredictionEvent {
  userId: string;
  /** Zero-based over index matching BallEvent.over. */
  over: number;
  points: number;
  status: Exclude<PredictionStatus, 'pending'>;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  correctCount: number;
}

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

/**
 * Represents a single simulated delivery in a match.
 */
export interface BallEvent {
  /** Unique identifier for idempotent handling on WebSocket clients. */
  id: string;
  /** Strictly increasing integer sequence per match (API contract field). */
  seq: number;
  /** Alias kept alongside `seq` for existing UI components. */
  sequence: number;
  /** Match identifier (e.g. "demo"). */
  matchId: string;
  /** Innings number: 1 for first batting side, 2 for the chase. */
  innings: 1 | 2;
  /** Zero-based completed over count (e.g. 0 during the 1st over, 19 during the 20th). */
  over: number;
  /** Delivery number within the current over (1 to 6 for legal deliveries). */
  ballInOver: number;
  /** Human-readable over notation such as "0.1" or "14.3". */
  overLabel: string;
  /** Name of the striker facing this delivery. */
  batsman: string;
  /** Name of the bowler delivering this ball. */
  bowler: string;
  /** Runs credited off the bat (0..6). */
  runs: number;
  /** Extra type awarded on this delivery. */
  extras: ExtraType;
  /** Runs credited from extras (1 for wide/no-ball, 1..4 for bye, 0 for none). */
  extraRuns: number;
  /** Total team runs added from this delivery (runs + extraRuns). */
  totalRuns: number;
  /** False for wides and no-balls, which must be re-bowled. */
  isLegalDelivery: boolean;
  /** Whether a wicket fell on this delivery. */
  isWicket: boolean;
  /** Dismissal method when isWicket is true, otherwise null. */
  wicketType: WicketType | null;
  /** Name of the dismissed batter when isWicket is true, otherwise null. */
  dismissedBatsman: string | null;
  /** Short play-by-play template commentary text (shown immediately). */
  commentary: string;
  /** Optional Gemini-generated one-line commentary (saved asynchronously after the ball). */
  ai_commentary?: string | null;
  /** ISO-8601 timestamp when the ball was generated. */
  timestamp: string;
}

/**
 * Live batting statistics for one of the two batters currently at the crease.
 */
export interface BatsmanState {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  onStrike: boolean;
}

/**
 * Live bowling statistics for the bowler operating the current over.
 */
export interface BowlerState {
  name: string;
  overs: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

/**
 * Team identity and squad roster metadata.
 */
export interface TeamInfo {
  code: string;
  name: string;
  players: string[];
  bowlers: string[];
}

/**
 * Compact summary of a completed first innings for scorecard context.
 */
export interface InningsSummary {
  teamCode: string;
  teamName: string;
  score: number;
  wickets: number;
  overs: string;
}

/**
 * Full live match state returned by GET /matches/:id and WebSocket snapshots.
 */
export interface MatchState {
  id: string;
  /** Increments every time the continuous demo match automatically restarts. */
  matchNumber: number;
  title: string;
  format: 'T20';
  venue: string;
  status: MatchStatus;
  totalOvers: number;
  innings: 1 | 2;
  battingTeam: { code: string; name: string };
  bowlingTeam: { code: string; name: string };
  score: number;
  wickets: number;
  /** Cricket over string formatted as "<completedOvers>.<ballsInCurrentOver>", e.g. "5.4". */
  overs: string;
  legalBalls: number;
  /** The two batters currently at the crease (striker and non-striker). */
  currentBatsmen: BatsmanState[];
  /** The bowler delivering the current over. */
  currentBowler: BowlerState;
  /** Current run rate (runs per over, rounded to 2 decimals). */
  runRate: number;
  /** Required run rate during the 2nd innings chase, otherwise null. */
  requiredRunRate: number | null;
  /** Target score to win during the 2nd innings, otherwise null. */
  target: number | null;
  /** First innings total once the 2nd innings begins, otherwise null. */
  firstInnings: InningsSummary | null;
  /** Outcome message when the previous match finishes (briefly shown during auto-restart). */
  lastResult: string | null;
  /** Last 12 balls in chronological order (oldest to newest) for over/ball strips. */
  last12Balls: BallEvent[];
  updatedAt: string;
}

/**
 * Lightweight list item returned by GET /matches.
 */
export interface MatchSummary {
  id: string;
  matchNumber: number;
  title: string;
  format: 'T20';
  venue: string;
  status: MatchStatus;
  innings: 1 | 2;
  battingTeam: { code: string; name: string };
  bowlingTeam: { code: string; name: string };
  score: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  lastResult: string | null;
  updatedAt: string;
}

/**
 * Messages clients may send over WebSocket.
 */
export interface WsClientMessage {
  type: 'subscribe' | 'unsubscribe' | 'ping';
  matchId?: string;
}

/**
 * Messages the server broadcasts over WebSocket.
 */
export type WsServerMessage =
  | { type: 'match:snapshot'; matchId: string; data: MatchState }
  | { type: 'ball'; seq: number; ball: BallEvent; state: MatchState }
  | { type: 'ball:new'; matchId: string; data: { ball: BallEvent; state: MatchState } }
  | { type: 'innings:change'; matchId: string; data: { message: string; state: MatchState } }
  | { type: 'match:reset'; matchId: string; data: { previousResult: string; state: MatchState } }
  | { type: 'leaderboard'; leaderboard: LeaderboardEntry[] }
  | {
      type: 'prediction_result';
      userId: string;
      over: number;
      points: number;
      status: Exclude<PredictionStatus, 'pending'>;
    }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat:history'; messages: ChatMessage[] }
  | { type: 'commentary'; seq: number; text: string }
  | { type: 'pong'; timestamp: string }
  | { type: 'error'; message: string };
