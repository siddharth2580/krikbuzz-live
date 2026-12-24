import { useCallback, useEffect, useState } from 'react';
import { Trophy } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type { LeaderboardEntry, LeaderboardResponse } from '../types.ts';

interface LeaderboardCardProps {
  matchId: string;
  matchNumber: number | null;
  liveLeaderboard: LeaderboardEntry[] | null;
  leaderboardVersion: number;
}

/**
 * Live Top-20 Leaderboard card rendered on the Live Match page (`#leaderboard`).
 * - Updates live over WebSocket when viewing the current match.
 * - Optional toggle switches between Current Match and cumulative All Matches.
 * - Highlights the currently logged-in fan.
 * - Never displays emails.
 */
export function LeaderboardCard({
  matchId,
  matchNumber,
  liveLeaderboard,
  leaderboardVersion,
}: LeaderboardCardProps) {
  const { user } = useAuth();
  const [scope, setScope] = useState<'match' | 'all'>('match');
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchLeaderboard = useCallback(
    async (targetScope: 'match' | 'all') => {
      const query = targetScope === 'all' ? '?scope=all' : '';
      try {
        const res = await fetch(
          `/api/matches/${encodeURIComponent(matchId)}/leaderboard${query}`,
          { headers: { Accept: 'application/json' } },
        );
        if (!res.ok) {
          setErrorMessage('Could not load leaderboard.');
          return;
        }
        const json = (await res.json()) as LeaderboardResponse;
        setEntries(json.leaderboard);
        setErrorMessage(null);
      } catch {
        setErrorMessage('Network error while loading leaderboard.');
      } finally {
        setIsLoading(false);
      }
    },
    [matchId],
  );

  // Initial load and refresh when scope or matchNumber changes.
  useEffect(() => {
    setIsLoading((prev) => (entries.length === 0 ? true : prev));
    void fetchLeaderboard(scope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchLeaderboard, scope, matchNumber]);

  // Apply live WebSocket leaderboard pushes immediately when viewing current match.
  useEffect(() => {
    if (leaderboardVersion === 0) return;
    if (scope === 'match' && liveLeaderboard !== null) {
      setEntries(liveLeaderboard);
      setErrorMessage(null);
      setIsLoading(false);
    } else if (scope === 'all') {
      void fetchLeaderboard('all');
    }
  }, [fetchLeaderboard, leaderboardVersion, liveLeaderboard, scope]);

  return (
    <section
      id="leaderboard"
      aria-labelledby="leaderboard-heading"
      className="scroll-mt-20 bg-surface border border-line rounded-2xl p-4 sm:p-5 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <h2 id="leaderboard-heading" className="text-sm sm:text-base font-bold text-ink">
            Leaderboard
          </h2>
        </div>

        <div
          role="tablist"
          aria-label="Leaderboard scope"
          className="inline-flex items-center p-0.5 rounded-lg bg-surface-subtle border border-line"
        >
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'match'}
            onClick={() => setScope('match')}
            className={`min-h-[36px] sm:min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent whitespace-nowrap ${
              scope === 'match'
                ? 'bg-surface-raised text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            This Match
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'all'}
            onClick={() => setScope('all')}
            className={`min-h-[36px] sm:min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent whitespace-nowrap ${
              scope === 'all'
                ? 'bg-surface-raised text-ink'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            All Matches
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="mt-4 space-y-2" aria-busy="true" aria-label="Loading leaderboard">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-10 rounded-lg bg-surface-subtle border border-line animate-pulse"
            />
          ))}
        </div>
      ) : errorMessage ? (
        <div
          role="alert"
          className="mt-4 px-3 py-2.5 rounded-lg bg-warn-bg border border-warn-border text-xs text-warn-text flex items-center justify-between gap-2"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void fetchLeaderboard(scope)}
            className="text-xs font-semibold text-ink underline underline-offset-2 shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="mt-4 py-7 px-4 text-center rounded-xl bg-surface-subtle border border-line">
          <p className="text-sm font-medium text-ink-secondary">No predictions scored yet</p>
          <p className="mt-1 text-xs text-ink-muted">
            Points appear here as soon as an over with predictions finishes.
          </p>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <th scope="col" className="pb-2 pr-2 w-10">
                  #
                </th>
                <th scope="col" className="pb-2 pr-2">
                  Fan
                </th>
                <th scope="col" className="pb-2 px-2 text-right hidden min-[420px]:table-cell">
                  Picks
                </th>
                <th scope="col" className="pb-2 px-2 text-right hidden min-[420px]:table-cell">
                  Exact
                </th>
                <th scope="col" className="pb-2 pl-2 text-right">
                  Pts
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {entries.map((entry) => {
                const isCurrentUser = Boolean(user && entry.userId === user.id);
                return (
                  <tr
                    key={entry.userId}
                    className={`transition-colors duration-150 ${
                      isCurrentUser
                        ? 'bg-accent-soft/45'
                        : 'hover:bg-surface-subtle/80'
                    }`}
                  >
                    <td className="py-2.5 pr-2 font-mono text-xs font-semibold text-ink-muted">
                      {entry.rank}
                    </td>
                    <td className="py-2.5 pr-2 min-w-0 max-w-[160px] sm:max-w-none">
                      <span className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                        <span
                          className={`text-sm truncate ${
                            isCurrentUser ? 'font-bold text-accent-text' : 'font-medium text-ink'
                          }`}
                        >
                          {entry.name}
                        </span>
                        {isCurrentUser ? (
                          <span className="text-[10px] font-semibold text-accent-text shrink-0">
                            (You)
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-ink-secondary hidden min-[420px]:table-cell">
                      {entry.predictionsCount}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-ink-secondary hidden min-[420px]:table-cell">
                      {entry.correctCount}
                    </td>
                    <td className="py-2.5 pl-2 text-right font-mono text-sm font-bold text-ink">
                      {entry.points}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
