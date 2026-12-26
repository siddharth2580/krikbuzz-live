import { config } from '../config.ts';
import { AUSTRALIA, DEMO_VENUE, INDIA } from '../data/teams.ts';
import {
  getLastBallsChronological,
  getMaxBallSequence,
  updateBallAiCommentary,
} from '../db/ballsRepo.ts';
import { loadMatchRecord } from '../db/matchesRepo.ts';
import { getLeaderboard, scoreOverPredictionsTransaction } from '../db/predictionsRepo.ts';
import {
  generateAiCommentary,
  shouldGenerateAiCommentary,
} from '../services/commentaryService.ts';
import {
  createBatsmanState,
  createMatchRecord,
  formatOvers,
  matchStore,
  type InternalMatchRecord,
} from '../services/matchStore.ts';
import { calculateOverTotalRuns } from '../services/predictionService.ts';
import type { BallEvent, ExtraType, TeamInfo, WicketType } from '../types.ts';

export interface DeliveryOutcome {
  runs: number;
  extras: ExtraType;
  extraRuns: number;
  isWicket: boolean;
  wicketType: WicketType | null;
}

const WICKET_TYPES: WicketType[] = ['bowled', 'caught', 'lbw', 'run-out', 'stumped'];

/**
 * Picks a weighted delivery outcome tuned for an exciting T20 tempo:
 * - ~6% wickets
 * - ~4% wides, ~1.5% no-balls, ~1.5% byes
 * - Remaining ~87% legal bat outcomes (dots, 1s, 2s, 3s, 4s, 6s)
 */
function rollDeliveryOutcome(): DeliveryOutcome {
  const roll = Math.random();

  if (roll < 0.04) {
    return { runs: 0, extras: 'wide', extraRuns: 1, isWicket: false, wicketType: null };
  }
  if (roll < 0.055) {
    const offNoBall = Math.random() < 0.25 ? 4 : Math.random() < 0.5 ? 1 : 0;
    return { runs: offNoBall, extras: 'no-ball', extraRuns: 1, isWicket: false, wicketType: null };
  }
  if (roll < 0.07) {
    const byeRuns = Math.random() < 0.7 ? 1 : Math.random() < 0.9 ? 2 : 4;
    return { runs: 0, extras: 'bye', extraRuns: byeRuns, isWicket: false, wicketType: null };
  }
  if (roll < 0.13) {
    const wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
    return { runs: 0, extras: 'none', extraRuns: 0, isWicket: true, wicketType };
  }

  const batRoll = Math.random();
  if (batRoll < 0.30) {
    return { runs: 0, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.65) {
    return { runs: 1, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.78) {
    return { runs: 2, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.81) {
    return { runs: 3, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
  }
  if (batRoll < 0.93) {
    return { runs: 4, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
  }
  return { runs: 6, extras: 'none', extraRuns: 0, isWicket: false, wicketType: null };
}

/**
 * Generates a short placeholder commentary line for a simulated ball.
 * (Can be replaced or enriched by a live commentary feed or AI in a later step.)
 */
function buildCommentary(
  bowler: string,
  batsman: string,
  outcome: DeliveryOutcome,
): string {
  if (outcome.isWicket) {
    return `OUT! ${bowler} to ${batsman} — ${outcome.wicketType}. Huge breakthrough!`;
  }
  if (outcome.extras === 'wide') {
    return `Wide ball from ${bowler}, drifts down the leg side. +1 extra.`;
  }
  if (outcome.extras === 'no-ball') {
    return outcome.runs > 0
      ? `No-ball! Overstepped by ${bowler} and ${batsman} punishes it for ${outcome.runs}.`
      : `No-ball! ${bowler} oversteps, free run awarded.`;
  }
  if (outcome.extras === 'bye') {
    return `Swing and a miss past the keeper — ${outcome.extraRuns} bye(s) taken.`;
  }
  if (outcome.runs === 6) {
    return `SIX! ${batsman} launches ${bowler} high into the stands.`;
  }
  if (outcome.runs === 4) {
    return `FOUR! ${batsman} finds the gap off ${bowler} with crisp timing.`;
  }
  if (outcome.runs === 0) {
    return `Dot ball. ${bowler} keeps ${batsman} quiet on a tight line.`;
  }
  return `${bowler} to ${batsman}, ${outcome.runs} run${outcome.runs === 1 ? '' : 's'} taken.`;
}

/**
 * Swaps the striker and non-striker at the crease.
 */
function swapStrike(record: InternalMatchRecord): void {
  const prevStriker = record.striker;
  record.striker = { ...record.nonStriker, onStrike: true };
  record.nonStriker = { ...prevStriker, onStrike: false };
}

/**
 * Advances to the next bowler in the bowling team's rotation so the same bowler
 * does not bowl consecutive overs.
 */
function rotateBowler(record: InternalMatchRecord): void {
  const bowlers = record.bowlingTeam.bowlers;
  record.currentBowlerIndex = (record.currentBowlerIndex + 1) % bowlers.length;
  record.currentBowlerName = bowlers[record.currentBowlerIndex];
  matchStore.getOrCreateBowlerStats(record, record.currentBowlerName);
}

/**
 * Computes the human-readable final result when the 2nd innings concludes.
 */
function buildMatchResult(record: InternalMatchRecord): string {
  const target = record.target ?? 0;
  const firstInningsScore = target - 1;

  if (record.score >= target) {
    const wicketsInHand = config.maxWickets - record.wickets;
    return `${record.battingTeam.name} won by ${wicketsInHand} wicket${wicketsInHand === 1 ? '' : 's'}`;
  }
  if (record.score === firstInningsScore) {
    return `Match tied between ${record.teamA.name} and ${record.teamB.name}`;
  }
  const runMargin = firstInningsScore - record.score;
  return `${record.bowlingTeam.name} won by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
}

/**
 * Switches the match from 1st innings to 2nd innings chase mode.
 */
async function startSecondInnings(record: InternalMatchRecord): Promise<void> {
  const firstInningsScore = record.score;
  record.firstInnings = {
    teamCode: record.battingTeam.code,
    teamName: record.battingTeam.name,
    score: record.score,
    wickets: record.wickets,
    overs: formatOvers(record.legalBalls),
  };
  record.target = firstInningsScore + 1;

  // Swap batting and bowling sides for the chase.
  const previousBatting = record.battingTeam;
  record.battingTeam = record.bowlingTeam;
  record.bowlingTeam = previousBatting;

  // Reset innings counters and initialize openers + opening bowler.
  record.innings = 2;
  record.score = 0;
  record.wickets = 0;
  record.legalBalls = 0;
  record.nextBatterIndex = 2;
  record.currentBowlerIndex = 0;
  record.striker = createBatsmanState(record.battingTeam.players[0], true);
  record.nonStriker = createBatsmanState(record.battingTeam.players[1], false);
  record.bowlerStats.clear();
  record.currentBowlerName = record.bowlingTeam.bowlers[0];
  matchStore.getOrCreateBowlerStats(record, record.currentBowlerName);
  record.status = 'live';

  const message = `Innings break complete. ${record.battingTeam.name} need ${record.target} runs in ${record.totalOvers} overs.`;
  await matchStore.notifyInningsChange(record, message);
}

/**
 * Always-live T20 ball simulator for the demo match (id: "demo").
 * Uses a single setInterval timer on the server so all clients stay in sync.
 */
class BallSimulator {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isStepping = false;

  /**
   * Restores the demo match (and its last 500 balls) from PostgreSQL when available,
   * otherwise starts a fresh demo match, then begins the interval timer.
   */
  public async start(): Promise<void> {
    if (this.isRunning) return;

    if (!matchStore.getRecord(config.demoMatchId)) {
      const restored = await this.tryRestoreDemoMatch();
      if (restored) {
        await matchStore.setMatch(restored);
        console.log(
          `[simulator] Restored match "${restored.id}" (#${restored.matchNumber}, ${restored.score}/${restored.wickets} in ${formatOvers(restored.legalBalls)} ov, ${restored.balls.length} balls loaded).`,
        );
      } else {
        const initialRecord = createMatchRecord(
          config.demoMatchId,
          INDIA,
          AUSTRALIA,
          DEMO_VENUE,
          1,
        );
        await matchStore.setMatch(initialRecord);
        console.log(`[simulator] Starting fresh demo match "${config.demoMatchId}".`);
      }
    }

    this.isRunning = true;
    this.timer = setInterval(() => {
      void this.stepDemoMatch();
    }, config.demoBallIntervalMs);

    console.log(
      `[simulator] Started demo match "${config.demoMatchId}" (1 ball every ${config.demoBallIntervalMs}ms)`,
    );
  }

  /**
   * Stops the interval cleanly during graceful shutdown.
   */
  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  public getStatus(): { running: boolean; intervalMs: number; matchId: string } {
    return {
      running: this.isRunning,
      intervalMs: config.demoBallIntervalMs,
      matchId: config.demoMatchId,
    };
  }

  /**
   * Attempts to restore the demo match state and its last 500 balls from PostgreSQL.
   * Returns null if no match has been saved yet or if loading fails for any reason,
   * so the simulator cleanly falls back to starting a fresh match.
   */
  private async tryRestoreDemoMatch(): Promise<InternalMatchRecord | null> {
    try {
      const saved = await loadMatchRecord(config.demoMatchId);
      if (!saved) {
        return null;
      }

      const balls = await getLastBallsChronological(config.demoMatchId, config.restoreBallLimit);
      const maxDbSequence = await getMaxBallSequence(config.demoMatchId);

      return {
        ...saved,
        // Ensure the next ball sequence is strictly greater than any row already in PostgreSQL.
        ballSequence: Math.max(saved.ballSequence, maxDbSequence),
        balls,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[simulator] Failed to restore match "${config.demoMatchId}" from PostgreSQL (${message}). Starting fresh.`,
      );
      return null;
    }
  }

  /**
   * Advances the given match by one ball immediately (used by both the interval loop
   * and the admin POST /api/matches/:id/simulate { action: "next" } endpoint).
   * An optional `outcomeOverride` lets automated tests verify extras and exact over scoring
   * through the real simulator path without exposing any override over HTTP.
   */
  public async triggerNextBall(
    matchId: string = config.demoMatchId,
    outcomeOverride?: DeliveryOutcome,
  ): Promise<{
    ball: BallEvent;
    state: ReturnType<typeof matchStore.getMatchState>;
  } | null> {
    const result = await this.stepMatch(matchId, outcomeOverride);
    if (!result) return null;
    return {
      ball: result,
      state: matchStore.getMatchState(matchId),
    };
  }

  /**
   * Immediately replaces a match with a fresh match #N+1 while keeping `ballSequence`
   * strictly monotonic so PostgreSQL replay and `since` cursors never collide.
   */
  public async forceResetMatch(
    matchId: string = config.demoMatchId,
  ): Promise<ReturnType<typeof matchStore.getMatchState>> {
    const record = matchStore.getRecord(matchId);
    if (!record) return null;

    const nextMatchNumber = record.matchNumber + 1;
    const nextTeamA: TeamInfo = nextMatchNumber % 2 === 1 ? INDIA : AUSTRALIA;
    const nextTeamB: TeamInfo = nextMatchNumber % 2 === 1 ? AUSTRALIA : INDIA;
    const freshMatch = createMatchRecord(
      matchId,
      nextTeamA,
      nextTeamB,
      DEMO_VENUE,
      nextMatchNumber,
      'Match reset by admin',
      record.ballSequence,
    );
    return matchStore.resetMatch(freshMatch, 'Match reset by admin');
  }

  /**
   * Advances the demo match by exactly one delivery, guarded so overlapping timer
   * ticks never race if a PostgreSQL round-trip takes longer than the interval.
   */
  private async stepDemoMatch(): Promise<void> {
    if (this.isStepping) return;
    this.isStepping = true;
    try {
      await this.stepMatch(config.demoMatchId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[simulator] Unexpected error during demo match tick:', message);
    } finally {
      this.isStepping = false;
    }
  }

  private async stepMatch(
    matchId: string,
    outcomeOverride?: DeliveryOutcome,
  ): Promise<BallEvent | null> {
    const record = matchStore.getRecord(matchId);
    if (!record) return null;

    const outcome = outcomeOverride ?? rollDeliveryOutcome();
    const isLegalDelivery = outcome.extras !== 'wide' && outcome.extras !== 'no-ball';
    const totalRuns = outcome.runs + outcome.extraRuns;
    const completedMatchNumber = record.matchNumber;
    const completedInnings = record.innings;

    // Determine over and ballInOver BEFORE mutating legalBalls.
    const over = Math.floor(record.legalBalls / config.ballsPerOver);
    const ballInOver = (record.legalBalls % config.ballsPerOver) + 1;
    const overLabel = `${over}.${ballInOver}`;

    const facingBatter = record.striker.name;
    const activeBowler = record.currentBowlerName;
    const bowlerStats = matchStore.getOrCreateBowlerStats(record, activeBowler);

    // 1. Update team score and legal ball count.
    record.score += totalRuns;
    if (isLegalDelivery) {
      record.legalBalls += 1;
      record.striker.balls += 1;
      bowlerStats.legalBalls += 1;
      bowlerStats.overs = formatOvers(bowlerStats.legalBalls);
    }

    // 2. Update batter runs and boundary counts.
    if (outcome.runs > 0) {
      record.striker.runs += outcome.runs;
      if (outcome.runs === 4) record.striker.fours += 1;
      if (outcome.runs === 6) record.striker.sixes += 1;
    }

    // 3. Byes do not count against the bowler's runs conceded.
    if (outcome.extras !== 'bye') {
      bowlerStats.runsConceded += totalRuns;
    }

    // 4. Handle wickets and bring in the next batter if available.
    let dismissedBatsman: string | null = null;
    if (outcome.isWicket) {
      record.wickets += 1;
      dismissedBatsman = facingBatter;
      // Run-outs are not credited to the bowler's wicket tally in cricket.
      if (outcome.wicketType !== 'run-out') {
        bowlerStats.wickets += 1;
      }

      if (record.wickets < config.maxWickets && record.nextBatterIndex < record.battingTeam.players.length) {
        const nextBatterName = record.battingTeam.players[record.nextBatterIndex];
        record.nextBatterIndex += 1;
        record.striker = createBatsmanState(nextBatterName, true);
      }
    }

    // 5. Build and record the immutable ball event in the store (triggers WebSocket broadcast).
    record.ballSequence += 1;
    const ball: BallEvent = {
      id: `${record.id}-m${record.matchNumber}-b${record.ballSequence}`,
      seq: record.ballSequence,
      sequence: record.ballSequence,
      matchId: record.id,
      innings: record.innings,
      over,
      ballInOver,
      overLabel,
      batsman: facingBatter,
      bowler: activeBowler,
      runs: outcome.runs,
      extras: outcome.extras,
      extraRuns: outcome.extraRuns,
      totalRuns,
      isLegalDelivery,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      dismissedBatsman,
      commentary: buildCommentary(activeBowler, facingBatter, outcome),
      ai_commentary: null,
      timestamp: new Date().toISOString(),
    };

    // Live ball is persisted and broadcast FIRST so neither prediction scoring
    // nor AI commentary ever delays the real-time feed.
    await matchStore.recordBall(record, ball);

    // Fire-and-forget: generate AI commentary only when eligible (respects COMMENTARY_MODE & cache).
    if (shouldGenerateAiCommentary(ball)) {
      void this.generateAndAttachAiCommentary(record.id, { ...ball });
    }

    // 6. Score predictions only once all 6 legal balls of the over are complete.
    //    Extras (wides/no-balls) do NOT increment `legalBalls`, so they never end an over early,
    //    while their `totalRuns` ARE summed into the over's total runs.
    const isOverComplete = isLegalDelivery && record.legalBalls % config.ballsPerOver === 0;
    if (isOverComplete) {
      try {
        const overTotalRuns = calculateOverTotalRuns(
          record,
          completedMatchNumber,
          completedInnings,
          over,
        );
        const scoredResults = await scoreOverPredictionsTransaction(
          record.id,
          completedMatchNumber,
          completedInnings,
          over,
          overTotalRuns,
        );
        if (scoredResults.length > 0) {
          for (const result of scoredResults) {
            matchStore.emitPredictionResult(record.id, result);
          }
          const leaderboard = await getLeaderboard(record.id, completedMatchNumber, 'match');
          matchStore.emitLeaderboardUpdate(record.id, leaderboard);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          `[simulator] Failed to score predictions for "${record.id}" over ${over}:`,
          message,
        );
      }
    }

    // 7. Rotate strike on odd runs scored (off bat or byes).
    let stateMutatedAfterBall = false;
    const runsThatRotateStrike = outcome.runs + (outcome.extras === 'bye' ? outcome.extraRuns : 0);
    if (!outcome.isWicket && runsThatRotateStrike % 2 === 1) {
      swapStrike(record);
      stateMutatedAfterBall = true;
    }

    // 8. Rotate strike & change bowler at the end of every completed over.
    const maxLegalBalls = record.totalOvers * config.ballsPerOver;
    const isInningsFinished =
      record.wickets >= config.maxWickets ||
      record.legalBalls >= maxLegalBalls ||
      (record.innings === 2 && record.target !== null && record.score >= record.target);

    if (isInningsFinished) {
      if (record.innings === 1) {
        await startSecondInnings(record);
      } else {
        const result = buildMatchResult(record);
        const nextMatchNumber = record.matchNumber + 1;
        // Alternate who bats first each new match for variety.
        const nextTeamA: TeamInfo = nextMatchNumber % 2 === 1 ? INDIA : AUSTRALIA;
        const nextTeamB: TeamInfo = nextMatchNumber % 2 === 1 ? AUSTRALIA : INDIA;
        const freshMatch = createMatchRecord(
          config.demoMatchId,
          nextTeamA,
          nextTeamB,
          DEMO_VENUE,
          nextMatchNumber,
          result,
          // Keep ball sequence strictly increasing across matches so DB history pagination never collides.
          record.ballSequence,
        );
        await matchStore.resetMatch(freshMatch, result);
        console.log(`[simulator] Match ended (${result}). Auto-starting match #${nextMatchNumber}.`);
      }
      return ball;
    }

    if (isOverComplete) {
      swapStrike(record);
      rotateBowler(record);
      stateMutatedAfterBall = true;
    }

    // Persist striker/non-striker and bowler changes so restarts resume on the exact next ball.
    if (stateMutatedAfterBall) {
      await matchStore.persistMatch(record);
    }

    return ball;
  }

  /**
   * Generates a one-line AI commentary upgrade in the background, saves it to
   * `balls.ai_commentary`, and broadcasts `{ type: "commentary", seq, text }`
   * to the match room. Never throws so background failures cannot crash the server.
   */
  private async generateAndAttachAiCommentary(matchId: string, ball: BallEvent): Promise<void> {
    try {
      const text = await generateAiCommentary(ball);
      if (!text) return;

      await updateBallAiCommentary(matchId, ball.seq, text);
      matchStore.attachAiCommentary(matchId, ball.seq, text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[commentary] Warning: Failed to save/broadcast AI commentary for seq=${ball.seq} (${message}).`,
      );
    }
  }
}

export const ballSimulator = new BallSimulator();
