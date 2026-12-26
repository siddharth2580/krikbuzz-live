import { config } from '../config.ts';
import { insertBall } from '../db/ballsRepo.ts';
import { upsertMatch } from '../db/matchesRepo.ts';
import type {
  BallEvent,
  BatsmanState,
  BowlerState,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchState,
  MatchSummary,
  ScoredPredictionEvent,
  TeamInfo,
} from '../types.ts';

/**
 * Internal mutable state kept in memory for each live match.
 * Separating this from the public MatchState prevents routes or callers from
 * accidentally mutating server-authoritative data.
 */
export interface InternalMatchRecord {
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
  /** Per-bowler live figures keyed by bowler name for the current innings. */
  bowlerStats: Map<string, BowlerState>;
  currentBowlerName: string;
  target: number | null;
  firstInnings: InningsSummary | null;
  lastResult: string | null;
  /** Sequence counter for generated balls inside the current match instance. */
  ballSequence: number;
  /** Bounded chronological history of balls (oldest first, max MAX_BALL_HISTORY). */
  balls: BallEvent[];
  updatedAt: string;
}

export type MatchEventListener =
  | { type: 'ball:new'; matchId: string; ball: BallEvent; state: MatchState }
  | { type: 'innings:change'; matchId: string; message: string; state: MatchState }
  | { type: 'match:reset'; matchId: string; previousResult: string; state: MatchState }
  | { type: 'leaderboard:update'; matchId: string; leaderboard: LeaderboardEntry[] }
  | { type: 'prediction:result'; matchId: string; result: ScoredPredictionEvent }
  | { type: 'chat:message'; matchId: string; message: ChatMessage }
  | { type: 'commentary'; matchId: string; seq: number; text: string };

type ListenerFn = (event: MatchEventListener) => void;

/**
 * Converts a legal delivery count into cricket over notation (e.g. 14 -> "2.2").
 */
export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / config.ballsPerOver);
  const ballsInOver = legalBalls % config.ballsPerOver;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Computes run rate as runs per over, rounded to 2 decimal places.
 */
export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  const oversFloat = legalBalls / config.ballsPerOver;
  return Number((runs / oversFloat).toFixed(2));
}

/**
 * Builds a fresh batting stats object for a player walking to the crease.
 */
export function createBatsmanState(name: string, onStrike: boolean): BatsmanState {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, onStrike };
}

/**
 * Builds a fresh bowling stats object for a bowler entering the attack.
 */
function createBowlerState(name: string): BowlerState {
  return { name, overs: '0.0', legalBalls: 0, runsConceded: 0, wickets: 0 };
}

/**
 * Creates a clean initial record for a new match between two teams.
 */
export function createMatchRecord(
  id: string,
  teamA: TeamInfo,
  teamB: TeamInfo,
  venue: string,
  matchNumber: number,
  lastResult: string | null = null,
  startingSequence = 0,
): InternalMatchRecord {
  const battingTeam = teamA;
  const bowlingTeam = teamB;
  const openingBowlerName = bowlingTeam.bowlers[0];
  const bowlerStats = new Map<string, BowlerState>();
  bowlerStats.set(openingBowlerName, createBowlerState(openingBowlerName));

  return {
    id,
    matchNumber,
    title: `${teamA.name} vs ${teamB.name}`,
    format: 'T20',
    venue,
    status: 'live',
    totalOvers: config.totalOvers,
    innings: 1,
    teamA,
    teamB,
    battingTeam,
    bowlingTeam,
    score: 0,
    wickets: 0,
    legalBalls: 0,
    nextBatterIndex: 2,
    currentBowlerIndex: 0,
    striker: createBatsmanState(battingTeam.players[0], true),
    nonStriker: createBatsmanState(battingTeam.players[1], false),
    bowlerStats,
    currentBowlerName: openingBowlerName,
    target: null,
    firstInnings: null,
    lastResult,
    ballSequence: startingSequence,
    balls: [],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * In-memory repository for live matches and their recent ball histories.
 * Uses a Map so adding more matches later (e.g. from a real feed or DB) is straightforward.
 */
class MatchStore {
  private readonly matches = new Map<string, InternalMatchRecord>();
  private readonly listeners = new Set<ListenerFn>();
  /** Per-match promise queue so DB writes always execute in strict order (match upsert before ball insert). */
  private readonly writeQueues = new Map<string, Promise<void>>();

  /**
   * Registers a callback (used by the WebSocket hub) to receive real-time events.
   * Returns an unsubscribe function.
   */
  public subscribe(listener: ListenerFn): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: MatchEventListener): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Serializes asynchronous PostgreSQL writes for a given match ID so foreign keys
   * and state snapshots never race or finish out of order.
   */
  private enqueueWrite(matchId: string, task: () => Promise<void>): Promise<void> {
    const previous = this.writeQueues.get(matchId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.writeQueues.set(matchId, next);
    return next;
  }

  /**
   * Inserts or replaces a match record in memory and persists it to PostgreSQL.
   */
  public async setMatch(record: InternalMatchRecord): Promise<void> {
    this.matches.set(record.id, record);
    await this.persistMatch(record);
  }

  /**
   * Safely persists the current match snapshot to PostgreSQL.
   * Errors are logged rather than thrown so transient glitches never stop the live loop.
   */
  public async persistMatch(record: InternalMatchRecord): Promise<void> {
    await this.enqueueWrite(record.id, async () => {
      try {
        await upsertMatch(record);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist match "${record.id}":`, message);
      }
    });
  }

  /**
   * Returns the mutable internal record for simulator updates.
   */
  public getRecord(matchId: string): InternalMatchRecord | undefined {
    return this.matches.get(matchId);
  }

  /**
   * Ensures a bowler entry exists in the current innings stats map and returns it.
   */
  public getOrCreateBowlerStats(record: InternalMatchRecord, name: string): BowlerState {
    let stats = record.bowlerStats.get(name);
    if (!stats) {
      stats = createBowlerState(name);
      record.bowlerStats.set(name, stats);
    }
    return stats;
  }

  /**
   * Returns a shallow, read-only public snapshot of a match's live state.
   */
  public getMatchState(matchId: string): MatchState | null {
    const record = this.matches.get(matchId);
    if (!record) return null;
    return this.toPublicState(record);
  }

  /**
   * Lists lightweight summaries for all active matches.
   */
  public listMatches(): MatchSummary[] {
    return Array.from(this.matches.values()).map((record) => ({
      id: record.id,
      matchNumber: record.matchNumber,
      title: record.title,
      format: record.format,
      venue: record.venue,
      status: record.status,
      innings: record.innings,
      battingTeam: { code: record.battingTeam.code, name: record.battingTeam.name },
      bowlingTeam: { code: record.bowlingTeam.code, name: record.bowlingTeam.name },
      score: record.score,
      wickets: record.wickets,
      overs: formatOvers(record.legalBalls),
      runRate: calculateRunRate(record.score, record.legalBalls),
      target: record.target,
      lastResult: record.lastResult,
      updatedAt: record.updatedAt,
    }));
  }

  /**
   * Returns up to `limit` most recent balls for a match (newest first).
   */
  public getRecentBalls(matchId: string, limit: number): BallEvent[] | null {
    const record = this.matches.get(matchId);
    if (!record) return null;

    const start = Math.max(0, record.balls.length - limit);
    return record.balls.slice(start).reverse().map((ball) => ({ ...ball }));
  }

  /**
   * Appends a ball to bounded in-memory history, persists it to PostgreSQL
   * (after upserting the parent match row), and emits a `ball:new` event.
   */
  public async recordBall(record: InternalMatchRecord, ball: BallEvent): Promise<MatchState> {
    record.balls.push(ball);

    // Keep memory usage bounded while preserving up to restoreBallLimit balls loaded from PostgreSQL.
    const memoryCap = Math.max(config.maxBallHistory, config.restoreBallLimit);
    if (record.balls.length > memoryCap) {
      record.balls.splice(0, record.balls.length - memoryCap);
    }

    record.updatedAt = ball.timestamp;

    // Persist the match row BEFORE inserting the ball so the foreign key always exists.
    await this.enqueueWrite(record.id, async () => {
      try {
        await upsertMatch(record);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist match "${record.id}":`, message);
        return;
      }
      try {
        await insertBall(ball);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[store] Failed to persist ball "${ball.id}":`, message);
      }
    });

    const state = this.toPublicState(record);
    this.emit({ type: 'ball:new', matchId: record.id, ball, state });
    return state;
  }

  /**
   * Notifies listeners that the match transitioned from innings 1 to innings 2.
   */
  public async notifyInningsChange(record: InternalMatchRecord, message: string): Promise<MatchState> {
    record.updatedAt = new Date().toISOString();
    await this.persistMatch(record);
    const state = this.toPublicState(record);
    this.emit({ type: 'innings:change', matchId: record.id, message, state });
    return state;
  }

  /**
   * Replaces a finished match with a fresh one and emits a `match:reset` event.
   */
  public async resetMatch(
    nextRecord: InternalMatchRecord,
    previousResult: string,
  ): Promise<MatchState> {
    this.matches.set(nextRecord.id, nextRecord);
    await this.persistMatch(nextRecord);
    const state = this.toPublicState(nextRecord);
    this.emit({
      type: 'match:reset',
      matchId: nextRecord.id,
      previousResult,
      state,
    });
    return state;
  }

  /**
   * Broadcasts updated leaderboard standings to listeners subscribed to a match.
   */
  public emitLeaderboardUpdate(matchId: string, leaderboard: LeaderboardEntry[]): void {
    this.emit({ type: 'leaderboard:update', matchId, leaderboard });
  }

  /**
   * Broadcasts an individual scored prediction result to listeners subscribed to a match.
   */
  public emitPredictionResult(matchId: string, result: ScoredPredictionEvent): void {
    this.emit({ type: 'prediction:result', matchId, result });
  }

  /**
   * Broadcasts a moderated chat message asynchronously via `setImmediate`
   * so chat fan-out never delays or blocks the live ball broadcast pipeline.
   */
  public emitChatMessage(matchId: string, message: ChatMessage): void {
    setImmediate(() => {
      this.emit({ type: 'chat:message', matchId, message });
    });
  }

  /**
   * Attaches Gemini-generated commentary to an already-broadcast ball (by `seq`)
   * in memory so subsequent REST/snapshot reads include it, then emits a lightweight
   * `commentary` update to subscribers in the match room.
   */
  public attachAiCommentary(matchId: string, seq: number, text: string): void {
    const record = this.matches.get(matchId);
    if (record) {
      const target = record.balls.find((b) => (b.seq ?? b.sequence) === seq);
      if (target) {
        target.ai_commentary = text;
      }
    }
    this.emit({ type: 'commentary', matchId, seq, text });
  }

  public getMatchCount(): number {
    return this.matches.size;
  }

  /**
   * Projects an internal record into the exact shape exposed by REST and WebSocket APIs.
   */
  private toPublicState(record: InternalMatchRecord): MatchState {
    const currentBowler = this.getOrCreateBowlerStats(record, record.currentBowlerName);
    const runRate = calculateRunRate(record.score, record.legalBalls);

    let requiredRunRate: number | null = null;
    if (record.innings === 2 && record.target !== null) {
      const runsRemaining = Math.max(0, record.target - record.score);
      const ballsRemaining = record.totalOvers * config.ballsPerOver - record.legalBalls;
      requiredRunRate =
        runsRemaining === 0
          ? 0
          : ballsRemaining > 0
            ? Number((runsRemaining / (ballsRemaining / config.ballsPerOver)).toFixed(2))
            : null;
    }

    return {
      id: record.id,
      matchNumber: record.matchNumber,
      title: record.title,
      format: record.format,
      venue: record.venue,
      status: record.status,
      totalOvers: record.totalOvers,
      innings: record.innings,
      battingTeam: { code: record.battingTeam.code, name: record.battingTeam.name },
      bowlingTeam: { code: record.bowlingTeam.code, name: record.bowlingTeam.name },
      score: record.score,
      wickets: record.wickets,
      overs: formatOvers(record.legalBalls),
      legalBalls: record.legalBalls,
      currentBatsmen: [
        { ...record.striker, onStrike: true },
        { ...record.nonStriker, onStrike: false },
      ],
      currentBowler: { ...currentBowler },
      runRate,
      requiredRunRate,
      target: record.target,
      firstInnings: record.firstInnings ? { ...record.firstInnings } : null,
      lastResult: record.lastResult,
      // Last 12 deliveries in chronological order so ball strips read left-to-right.
      last12Balls: record.balls.slice(-12).map((ball) => ({ ...ball })),
      updatedAt: record.updatedAt,
    };
  }
}

// Export a singleton store shared by the simulator, REST routes, and WebSocket hub.
export const matchStore = new MatchStore();
