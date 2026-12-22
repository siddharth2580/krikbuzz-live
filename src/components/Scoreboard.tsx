import type { MatchState } from '../types.ts';
import { getBallChipMeta } from '../utils/ballStyle.ts';

interface ScoreboardProps {
  match: MatchState | null;
  notice: string | null;
}

/**
 * Formats strike rate safely to avoid division by zero before a batter faces a ball.
 */
function calcStrikeRate(runs: number, balls: number): string {
  if (balls <= 0) return '0.0';
  return ((runs / balls) * 100).toFixed(1);
}

/**
 * Formats bowling economy rate safely (runs per over).
 */
function calcEconomy(runsConceded: number, legalBalls: number): string {
  if (legalBalls <= 0) return '0.00';
  return (runsConceded / (legalBalls / 6)).toFixed(2);
}

/**
 * Top scoreboard displaying live team score, overs, run rate, 2nd-innings target,
 * current batsmen, current bowler, and the last-12-balls timeline strip.
 */
export function Scoreboard({ match, notice }: ScoreboardProps) {
  if (!match) {
    return (
      <section
        aria-label="Live scoreboard loading"
        className="bg-slate-900 text-white rounded-2xl p-6 md:p-7 animate-pulse"
      >
        <div className="h-4 w-48 bg-slate-800 rounded" />
        <div className="mt-5 h-12 w-56 bg-slate-800 rounded" />
        <div className="mt-3 h-4 w-64 bg-slate-800 rounded" />
        <div className="mt-6 pt-5 border-t border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="h-14 bg-slate-800 rounded-lg" />
          <div className="h-14 bg-slate-800 rounded-lg" />
        </div>
      </section>
    );
  }

  const totalBallsInInnings = match.totalOvers * 6;
  const ballsRemaining = Math.max(0, totalBallsInInnings - match.legalBalls);
  const runsNeeded =
    match.innings === 2 && match.target !== null
      ? Math.max(0, match.target - match.score)
      : null;

  return (
    <section
      aria-label="Live scoreboard"
      className="bg-slate-900 text-white rounded-2xl overflow-hidden shadow-sm border border-slate-800"
    >
      {/* Match context header */}
      <div className="px-5 pt-5 md:px-7 md:pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-white">{match.title}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>{match.format}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>{match.venue}</span>
          </div>
          <span className="font-mono text-slate-300 tabular-nums">
            Match #{match.matchNumber} · {match.innings === 1 ? '1st Innings' : '2nd Innings'}
          </span>
        </div>

        {/* Transient banner for innings breaks or newly restarted matches */}
        {notice ? (
          <div
            role="status"
            className="mt-3 px-3.5 py-2 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-xs font-medium text-emerald-200"
          >
            {notice}
          </div>
        ) : match.lastResult && match.legalBalls < 12 ? (
          <p className="mt-2.5 text-xs text-emerald-300 font-medium">
            Previous match: {match.lastResult}
          </p>
        ) : null}

        {/* Dominant score line */}
        <div className="mt-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-800">
          <div>
            <div className="text-sm font-medium text-slate-300">
              {match.battingTeam.name} ({match.battingTeam.code})
              <span className="text-slate-500 font-normal"> vs {match.bowlingTeam.name}</span>
            </div>

            <div className="mt-1.5 flex items-baseline gap-3 font-mono tabular-nums">
              <span
                key={`${match.matchNumber}-${match.innings}-${match.score}-${match.wickets}`}
                className="text-4xl sm:text-5xl font-semibold tracking-tight text-white animate-score-flash"
              >
                {match.score}/{match.wickets}
              </span>
              <span className="text-lg sm:text-xl text-slate-300">
                {match.overs} <span className="text-sm text-slate-400">/ {match.totalOvers} ov</span>
              </span>
            </div>

            {match.firstInnings ? (
              <p className="mt-1.5 text-xs text-slate-400 font-mono tabular-nums">
                {match.firstInnings.teamCode} {match.firstInnings.score}/{match.firstInnings.wickets} ({match.firstInnings.overs} ov)
              </p>
            ) : null}
          </div>

          {/* Right side key rates & 2nd-innings chase target */}
          <div className="flex flex-wrap sm:flex-col sm:items-end gap-x-5 gap-y-1.5 font-mono tabular-nums text-sm">
            <div className="text-slate-200">
              <span className="text-slate-400 text-xs mr-1.5">Run Rate</span>
              <span className="font-semibold text-white">{match.runRate.toFixed(2)}</span>
            </div>

            {match.innings === 2 && match.target !== null ? (
              <>
                <div className="text-emerald-300">
                  <span className="text-slate-400 text-xs mr-1.5">Target</span>
                  <span className="font-semibold">{match.target}</span>
                  {match.requiredRunRate !== null ? (
                    <span className="text-xs text-slate-300 ml-2">
                      RRR {match.requiredRunRate.toFixed(2)}
                    </span>
                  ) : null}
                </div>
                {runsNeeded !== null && runsNeeded > 0 ? (
                  <p className="w-full sm:w-auto text-xs text-amber-300 font-sans">
                    Need {runsNeeded} run{runsNeeded === 1 ? '' : 's'} from {ballsRemaining} ball
                    {ballsRemaining === 1 ? '' : 's'}
                  </p>
                ) : null}
              </>
            ) : (
              <div className="text-xs text-slate-400 font-sans">
                {match.battingTeam.name} batting first
              </div>
            )}
          </div>
        </div>

        {/* Last 12 balls horizontal strip (oldest -> newest) */}
        <div className="py-4 border-b border-slate-800 flex items-center gap-3 overflow-x-auto">
          <span className="text-xs font-medium text-slate-400 whitespace-nowrap shrink-0">
            Last 12
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {match.last12Balls.length === 0 ? (
              <span className="text-xs text-slate-500">Waiting for first ball...</span>
            ) : (
              match.last12Balls.map((ball, idx) => {
                const chip = getBallChipMeta(ball);
                const isNewest = idx === match.last12Balls.length - 1;
                return (
                  <span
                    key={ball.id}
                    aria-label={`${ball.overLabel}: ${chip.ariaLabel}`}
                    title={`${ball.overLabel} — ${ball.commentary}`}
                    className={`inline-flex items-center justify-center min-w-[28px] h-7 px-1.5 rounded-full font-mono text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                      chip.className
                    } ${isNewest ? 'animate-chip-pop ring-2 ring-white/40' : ''}`}
                  >
                    {chip.label}
                  </span>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Current Batsmen & Current Bowler strip */}
      <div className="px-5 py-4 md:px-7 md:py-5 grid grid-cols-1 md:grid-cols-[1.4fr_1fr] gap-5 md:gap-8 bg-slate-950/50">
        {/* Current Batsmen */}
        <div>
          <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 text-[11px] font-medium text-slate-400 pb-2 border-b border-slate-800/80">
            <span>Batter</span>
            <span className="text-right w-16">R (B)</span>
            <span className="text-right w-12">4/6</span>
            <span className="text-right w-12">SR</span>
          </div>
          <div className="divide-y divide-slate-800/60">
            {match.currentBatsmen.map((batter) => (
              <div
                key={batter.name}
                className="grid grid-cols-[1fr_auto_auto_auto] gap-3 py-2.5 items-center text-sm"
              >
                <div className="min-w-0 flex items-center gap-1.5">
                  <span
                    className={`truncate ${
                      batter.onStrike ? 'font-semibold text-white' : 'text-slate-300'
                    }`}
                  >
                    {batter.name}
                  </span>
                  {batter.onStrike ? (
                    <span
                      className="text-emerald-400 font-bold shrink-0"
                      aria-label="On strike"
                      title="On strike"
                    >
                      *
                    </span>
                  ) : null}
                </div>
                <span className="text-right w-16 font-mono tabular-nums text-white font-semibold">
                  {batter.runs}
                  <span className="text-slate-400 font-normal">({batter.balls})</span>
                </span>
                <span className="text-right w-12 font-mono tabular-nums text-xs text-slate-300">
                  {batter.fours}/{batter.sixes}
                </span>
                <span className="text-right w-12 font-mono tabular-nums text-xs text-slate-300">
                  {calcStrikeRate(batter.runs, batter.balls)}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Current Bowler */}
        <div>
          <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 text-[11px] font-medium text-slate-400 pb-2 border-b border-slate-800/80">
            <span>Bowler</span>
            <span className="text-right w-10">Ov</span>
            <span className="text-right w-12">W-R</span>
            <span className="text-right w-12">Econ</span>
          </div>
          <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 py-2.5 items-center text-sm">
            <span className="font-semibold text-white truncate">{match.currentBowler.name}</span>
            <span className="text-right w-10 font-mono tabular-nums text-slate-200">
              {match.currentBowler.overs}
            </span>
            <span className="text-right w-12 font-mono tabular-nums text-white font-semibold">
              {match.currentBowler.wickets}-{match.currentBowler.runsConceded}
            </span>
            <span className="text-right w-12 font-mono tabular-nums text-xs text-slate-300">
              {calcEconomy(match.currentBowler.runsConceded, match.currentBowler.legalBalls)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
