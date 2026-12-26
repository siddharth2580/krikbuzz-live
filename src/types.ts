/**
 * Client-side TypeScript types mirroring the Krikbuzz Live backend payloads
 * from /server/types.ts. Keeping these explicit makes autocomplete and walkthroughs clear.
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
  /** Zero-based over index matching BallEvent.over (0 = Over 1). */
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points: number;
  createdAt: string;
}

export interface MyPredictionsResponse {
  matchId: string;
  matchNumber: number;
  innings: 1 | 2;
  openOver: number | null;
  state: 'open' | 'locked';
  predictions: PredictionRecord[];
}

export interface ScoredPredictionEvent {
  userId: string;
  over: number;
  points: number;
  status: Exclude<PredictionStatus, 'pending'>;
  receivedAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  correctCount: number;
}

export interface LeaderboardResponse {
  matchId: string;
  matchNumber: number;
  scope: 'match' | 'all';
  leaderboard: LeaderboardEntry[];
}

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface ChatHistoryResponse {
  messages: ChatMessage[];
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface BallEvent {
  id: string;
  seq: number;
  sequence: number;
  matchId: string;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  overLabel: string;
  batsman: string;
  bowler: string;
  runs: number;
  extras: ExtraType;
  extraRuns: number;
  totalRuns: number;
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissedBatsman: string | null;
  commentary: string;
  /** Optional Gemini-generated one-line commentary attached after the live ball arrives. */
  ai_commentary?: string | null;
  timestamp: string;
}

export interface BatsmanState {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  onStrike: boolean;
}

export interface BowlerState {
  name: string;
  overs: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

export interface InningsSummary {
  teamCode: string;
  teamName: string;
  score: number;
  wickets: number;
  overs: string;
}

export interface MatchState {
  id: string;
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
  overs: string;
  legalBalls: number;
  currentBatsmen: BatsmanState[];
  currentBowler: BowlerState;
  runRate: number;
  requiredRunRate: number | null;
  target: number | null;
  firstInnings: InningsSummary | null;
  lastResult: string | null;
  last12Balls: BallEvent[];
  updatedAt: string;
}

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
