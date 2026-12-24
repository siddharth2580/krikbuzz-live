import { config } from '../config.ts';
import type { InternalMatchRecord } from './matchStore.ts';
import type { PredictionBucket, PredictionStatus } from '../types.ts';

/**
 * Over numbering convention across Krikbuzz Live:
 * - Database, REST API, and WebSocket events use 0-based over numbers matching `BallEvent.over`:
 *   0 = 1st over ("Over 1"), 1 = 2nd over ("Over 2"), ..., 19 = 20th over ("Over 20").
 * - UI components add +1 only when displaying human-friendly labels.
 */
export const VALID_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export function isValidBucket(value: unknown): value is PredictionBucket {
  return typeof value === 'string' && VALID_BUCKETS.includes(value as PredictionBucket);
}

/**
 * Maps an over's total runs (including wides, no-balls, and byes) to its scoring bucket.
 */
export function getRunsBucket(totalRuns: number): PredictionBucket {
  if (totalRuns <= 5) return '0-5';
  if (totalRuns <= 10) return '6-10';
  return '11+';
}

/**
 * Scores a fan's predicted bucket against the actual over bucket:
 * - Exact match (`diff === 0`): 10 points (`won`)
 * - Adjacent bucket (`diff === 1`, i.e. 0-5 <-> 6-10 or 6-10 <-> 11+): 3 points (`near`)
 * - Non-adjacent (`diff === 2`, i.e. 0-5 <-> 11+): 0 points (`lost`)
 */
export function evaluatePrediction(
  predicted: PredictionBucket,
  actual: PredictionBucket,
): { status: Exclude<PredictionStatus, 'pending'>; points: number } {
  const diff = Math.abs(VALID_BUCKETS.indexOf(predicted) - VALID_BUCKETS.indexOf(actual));
  if (diff === 0) {
    return { status: 'won', points: 10 };
  }
  if (diff === 1) {
    return { status: 'near', points: 3 };
  }
  return { status: 'lost', points: 0 };
}

/**
 * Returns true if the given 0-based over has already started or finished
 * in the current match instance.
 *
 * Important edge case: wides and no-balls do NOT increment `legalBalls`,
 * yet they DO create a ball event with `ball.over === over`. Checking `record.balls`
 * ensures predictions lock immediately on the very first delivery of an over,
 * even if that first delivery is a wide or no-ball.
 */
export function hasOverStarted(
  record: InternalMatchRecord,
  innings: 1 | 2,
  over: number,
): boolean {
  if (innings < record.innings) {
    return true;
  }
  if (innings > record.innings) {
    return false;
  }

  const currentOver = Math.floor(record.legalBalls / config.ballsPerOver);
  if (over < currentOver) {
    return true;
  }

  const matchPrefix = `${record.id}-m${record.matchNumber}-`;
  return record.balls.some(
    (ball) =>
      ball.id.startsWith(matchPrefix) &&
      ball.innings === innings &&
      ball.over === over,
  );
}

/**
 * Determines which upcoming 0-based over is currently open for predictions.
 * - Before ball 0 of over `k` is bowled: over `k` is `open`.
 * - As soon as any ball (legal or extra) of over `k` is bowled: over `k` is locked,
 *   and over `k + 1` becomes the open upcoming over (until `totalOvers` is reached).
 */
export function getOpenOverInfo(record: InternalMatchRecord): {
  matchNumber: number;
  innings: 1 | 2;
  /** Zero-based over open for prediction, or null if no upcoming over remains in this innings. */
  openOver: number | null;
  state: 'open' | 'locked';
} {
  const currentOver = Math.floor(record.legalBalls / config.ballsPerOver);

  if (currentOver >= record.totalOvers) {
    return {
      matchNumber: record.matchNumber,
      innings: record.innings,
      openOver: null,
      state: 'locked',
    };
  }

  const currentOverStarted = hasOverStarted(record, record.innings, currentOver);
  const candidateOver = currentOverStarted ? currentOver + 1 : currentOver;

  if (candidateOver >= record.totalOvers) {
    return {
      matchNumber: record.matchNumber,
      innings: record.innings,
      openOver: null,
      state: 'locked',
    };
  }

  return {
    matchNumber: record.matchNumber,
    innings: record.innings,
    openOver: candidateOver,
    state: 'open',
  };
}

/**
 * Computes total runs scored in a completed over (including wides, no-balls, and byes)
 * for a specific match instance and innings from the in-memory ball list.
 */
export function calculateOverTotalRuns(
  record: InternalMatchRecord,
  matchNumber: number,
  innings: 1 | 2,
  over: number,
): number {
  const matchPrefix = `${record.id}-m${matchNumber}-`;
  let total = 0;
  for (const ball of record.balls) {
    if (
      ball.id.startsWith(matchPrefix) &&
      ball.innings === innings &&
      ball.over === over
    ) {
      total += ball.totalRuns;
    }
  }
  return total;
}
