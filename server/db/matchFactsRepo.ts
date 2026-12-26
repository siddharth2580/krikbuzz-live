import { query } from './connection.ts';

export interface TopScorerFact {
  name: string;
  runs: number;
  balls: number;
}

export interface BestBowlerFact {
  name: string;
  wickets: number;
  runsConceded: number;
}

export interface RecentBallFact {
  over: string;
  batsman: string;
  bowler: string;
  runs: number;
  extras: string;
  extraRuns: number;
  wicket: boolean;
  wicketType: string | null;
}

export interface RecentWicketFact {
  over: string;
  batsman: string;
  bowler: string;
  wicketType: string;
}

/**
 * Fully grounded facts object computed exclusively in PostgreSQL for the current match/innings.
 * Intentionally excludes timestamps, internal IDs, and matchNumber so unrelated numbers
 * cannot leak into the prompt or the post-generation number guardrail.
 */
export interface MatchFacts {
  matchTitle: string;
  status: string;
  battingTeam: string | null;
  bowlingTeam: string | null;
  innings: number;
  target: number | null;
  score: number;
  wickets: number;
  overs: string;
  runRate: string;
  fours: number;
  sixes: number;
  extras: number;
  topScorers: TopScorerFact[];
  bestBowler: BestBowlerFact | null;
  last6Balls: RecentBallFact[];
  recentWickets: RecentWicketFact[];
}

interface MatchMetaRow {
  match_number: number;
  title: string;
  status: string;
  innings: number;
  state_json: string | null;
}

interface SummaryRow {
  score: string | number;
  wickets: string | number;
  legal_balls: string | number;
  fours: string | number;
  sixes: string | number;
  extras: string | number;
}

interface TopScorerRow {
  batsman: string;
  runs: string | number;
  balls: string | number;
}

interface BestBowlerRow {
  bowler: string;
  wickets: string | number;
  runs_conceded: string | number;
}

interface RecentBallRow {
  over: number;
  ball_in_over: number;
  batsman: string;
  bowler: string;
  runs: number;
  extras: string;
  extra_runs: number;
  is_wicket: number;
  wicket_type: string | null;
}

interface RecentWicketRow {
  over: number;
  ball_in_over: number;
  dismissed_batsman: string | null;
  batsman: string;
  bowler: string;
  wicket_type: string | null;
}

/**
 * Builds a complete, SQL-computed facts snapshot for the match's current innings.
 * Every numeric stat (score, wickets, overs, run rate, boundaries, extras, top scorer,
 * best bowler) is aggregated in PostgreSQL so Gemini never has to do math.
 *
 * Returns `null` if the match does not exist in PostgreSQL.
 */
export async function getMatchFactsFromDb(matchId: string): Promise<MatchFacts | null> {
  const matchRes = await query<MatchMetaRow>(
    `SELECT match_number, title, status, innings, state_json
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  const matchRow = matchRes.rows[0];
  if (!matchRow) {
    return null;
  }

  const matchNumber = Number(matchRow.match_number);
  const innings = Number(matchRow.innings);

  // Scope queries to the exact current match instance (ball IDs follow `${matchId}-m${matchNumber}-b${seq}`).
  // Using LEFT(...) avoids any SQL LIKE wildcard issues with underscores in match IDs.
  const ballIdPrefix = `${matchId}-m${matchNumber}-b`;

  let target: number | null = null;
  let battingTeam: string | null = null;
  let bowlingTeam: string | null = null;

  if (matchRow.state_json) {
    try {
      const parsed = JSON.parse(matchRow.state_json) as {
        target?: number | null;
        battingTeam?: { name?: string };
        bowlingTeam?: { name?: string };
      };
      target = typeof parsed.target === 'number' ? parsed.target : null;
      battingTeam = typeof parsed.battingTeam?.name === 'string' ? parsed.battingTeam.name : null;
      bowlingTeam = typeof parsed.bowlingTeam?.name === 'string' ? parsed.bowlingTeam.name : null;
    } catch {
      // Ignore malformed JSON metadata; core stats still come directly from `balls`.
    }
  }

  const [summaryRes, topScorersRes, bestBowlerRes, last6Res, recentWicketsRes] = await Promise.all([
    query<SummaryRow>(
      `SELECT
         COALESCE(SUM(total_runs), 0) AS score,
         COALESCE(SUM(CASE WHEN is_wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls,
         COALESCE(SUM(CASE WHEN runs = 4 THEN 1 ELSE 0 END), 0) AS fours,
         COALESCE(SUM(CASE WHEN runs = 6 THEN 1 ELSE 0 END), 0) AS sixes,
         COALESCE(SUM(extra_runs), 0) AS extras
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND LEFT(id, LENGTH($3)) = $3`,
      [matchId, innings, ballIdPrefix],
    ),
    query<TopScorerRow>(
      `WITH batter_totals AS (
         SELECT
           batsman,
           COALESCE(SUM(runs), 0) AS runs,
           COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS balls
         FROM balls
         WHERE match_id = $1 AND innings = $2 AND LEFT(id, LENGTH($3)) = $3
         GROUP BY batsman
       )
       SELECT batsman, runs, balls
       FROM batter_totals
       WHERE runs = (SELECT MAX(runs) FROM batter_totals)
       ORDER BY balls ASC, batsman ASC`,
      [matchId, innings, ballIdPrefix],
    ),
    query<BestBowlerRow>(
      `SELECT
         bowler,
         COALESCE(SUM(CASE WHEN is_wicket = 1 AND COALESCE(wicket_type, '') <> 'run-out' THEN 1 ELSE 0 END), 0) AS wickets,
         COALESCE(SUM(CASE WHEN extras = 'bye' THEN 0 ELSE total_runs END), 0) AS runs_conceded
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND LEFT(id, LENGTH($3)) = $3
       GROUP BY bowler
       ORDER BY wickets DESC, runs_conceded ASC, bowler ASC
       LIMIT 1`,
      [matchId, innings, ballIdPrefix],
    ),
    query<RecentBallRow>(
      `SELECT over, ball_in_over, batsman, bowler, runs, extras, extra_runs, is_wicket, wicket_type
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND LEFT(id, LENGTH($3)) = $3
       ORDER BY sequence DESC
       LIMIT 6`,
      [matchId, innings, ballIdPrefix],
    ),
    query<RecentWicketRow>(
      `SELECT over, ball_in_over, dismissed_batsman, batsman, bowler, wicket_type
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND LEFT(id, LENGTH($3)) = $3 AND is_wicket = 1
       ORDER BY sequence DESC
       LIMIT 5`,
      [matchId, innings, ballIdPrefix],
    ),
  ]);

  const summary = summaryRes.rows[0];
  const score = Number(summary?.score ?? 0);
  const wickets = Number(summary?.wickets ?? 0);
  const legalBalls = Number(summary?.legal_balls ?? 0);
  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate = legalBalls > 0 ? ((score * 6) / legalBalls).toFixed(2) : '0.00';

  const topScorers: TopScorerFact[] = topScorersRes.rows.map((row) => ({
    name: row.batsman,
    runs: Number(row.runs),
    balls: Number(row.balls),
  }));

  const bowlerRow = bestBowlerRes.rows[0];
  const bestBowler: BestBowlerFact | null = bowlerRow
    ? {
        name: bowlerRow.bowler,
        wickets: Number(bowlerRow.wickets),
        runsConceded: Number(bowlerRow.runs_conceded),
      }
    : null;

  // Reverse last 6 balls so they read chronologically (oldest -> newest).
  const last6Balls: RecentBallFact[] = last6Res.rows.reverse().map((row) => ({
    over: `${Number(row.over)}.${Number(row.ball_in_over)}`,
    batsman: row.batsman,
    bowler: row.bowler,
    runs: Number(row.runs),
    extras: row.extras,
    extraRuns: Number(row.extra_runs),
    wicket: Boolean(Number(row.is_wicket)),
    wicketType: row.wicket_type,
  }));

  const recentWickets: RecentWicketFact[] = recentWicketsRes.rows.reverse().map((row) => ({
    over: `${Number(row.over)}.${Number(row.ball_in_over)}`,
    batsman: row.dismissed_batsman ?? row.batsman,
    bowler: row.bowler,
    wicketType: row.wicket_type ?? 'out',
  }));

  return {
    matchTitle: matchRow.title,
    status: matchRow.status,
    battingTeam,
    bowlingTeam,
    innings,
    target,
    score,
    wickets,
    overs,
    runRate,
    fours: Number(summary?.fours ?? 0),
    sixes: Number(summary?.sixes ?? 0),
    extras: Number(summary?.extras ?? 0),
    topScorers,
    bestBowler,
    last6Balls,
    recentWickets,
  };
}
