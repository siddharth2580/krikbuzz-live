import { useMemo, useState } from 'react';
import type { BallEvent } from '../types.ts';
import { getBallChipMeta } from '../utils/ballStyle.ts';

type FeedFilter = 'all' | 'boundary' | 'wicket' | 'extra';

interface BallFeedProps {
  balls: BallEvent[];
  latestBallId: string | null;
  isInitialLoading: boolean;
}

const FILTER_OPTIONS: { id: FeedFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'boundary', label: '4s & 6s' },
  { id: 'wicket', label: 'Wickets' },
  { id: 'extra', label: 'Extras' },
];

/**
 * Scrollable ball-by-ball commentary feed ordered newest-first.
 * Newly arrived WebSocket deliveries animate smoothly into the top row.
 */
export function BallFeed({ balls, latestBallId, isInitialLoading }: BallFeedProps) {
  const [filter, setFilter] = useState<FeedFilter>('all');

  const filteredBalls = useMemo(() => {
    if (filter === 'all') return balls;
    return balls.filter((ball) => getBallChipMeta(ball).category === filter);
  }, [balls, filter]);

  return (
    <section
      aria-label="Ball-by-ball commentary"
      className="min-w-0 w-full bg-surface border border-line rounded-2xl overflow-hidden flex flex-col lg:max-h-[calc(100vh-160px)]"
    >
      {/* Header with functional filter segmented control (stays fixed at top of card) */}
      <div className="px-4 py-3.5 sm:px-5 sm:py-4 border-b border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink">Ball-by-Ball Commentary</h2>
          <p className="text-xs text-ink-muted mt-0.5 tabular-nums break-words">
            {balls.length > 0
              ? `Showing ${filteredBalls.length} of ${balls.length} recent deliveries · newest first`
              : 'Waiting for live deliveries'}
          </p>
        </div>

        <div className="w-full sm:w-auto min-w-0 overflow-x-auto scrollbar-dark">
          <div
            role="group"
            aria-label="Filter deliveries"
            className="inline-flex items-center gap-1 p-1 bg-code-surface border border-line rounded-lg w-max"
          >
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setFilter(option.id)}
                  aria-pressed={active}
                  className={`px-3 py-2 min-h-[44px] sm:min-h-[34px] text-xs font-medium rounded-md transition-all duration-150 active:scale-[0.97] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer ${
                    active
                      ? 'bg-surface-raised text-ink border border-line-strong'
                      : 'text-ink-muted hover:text-ink hover:bg-surface/60 border border-transparent'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Compact color key rendered as clean unboxed inline legend */}
      <div className="px-4 sm:px-5 py-2.5 bg-surface-subtle border-b border-line flex flex-wrap items-center gap-x-3.5 sm:gap-x-4 gap-y-1 text-[11px] text-ink-secondary shrink-0">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-chip-four" aria-hidden="true" />
          Four
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-chip-six" aria-hidden="true" />
          Six
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-chip-wicket" aria-hidden="true" />
          Wicket
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-chip-extra" aria-hidden="true" />
          Wide / No-ball
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-chip-dot-border" aria-hidden="true" />
          Dot
        </span>
      </div>

      {/* Feed rows: only this list scrolls on desktop with a thin dark scrollbar */}
      <div className="flex-1 min-h-0 lg:overflow-y-auto scrollbar-dark">
      {isInitialLoading ? (
        <div className="divide-y divide-line">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="px-5 py-4 flex items-start gap-3.5 animate-pulse">
              <div className="w-10 h-10 rounded-full bg-surface-raised shrink-0" />
              <div className="flex-1 space-y-2 pt-1">
                <div className="h-3.5 w-32 bg-surface-raised rounded" />
                <div className="h-4 w-3/4 bg-surface-subtle rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredBalls.length === 0 ? (
        <div className="px-5 py-12 text-center flex flex-col items-center justify-center">
          <p className="text-sm font-medium text-ink">
            {balls.length === 0 ? 'No balls bowled yet' : 'No deliveries match this filter'}
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            {balls.length === 0
              ? 'New deliveries arrive automatically every 3 seconds.'
              : 'Switch back to All to see every delivery in the feed.'}
          </p>
          {filter !== 'all' ? (
            <button
              type="button"
              onClick={() => setFilter('all')}
              className="mt-4 min-h-[44px] px-4 py-2 text-xs font-medium text-accent-text bg-accent-soft/70 hover:bg-accent-soft border border-accent/40 rounded-lg transition-all duration-150 active:scale-[0.98] cursor-pointer"
            >
              Show all deliveries
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="divide-y divide-line" aria-live="polite" aria-relevant="additions">
          {filteredBalls.map((ball) => {
            const chip = getBallChipMeta(ball);
            const isNewest = ball.id === latestBallId;
            return (
              <li
                key={ball.id}
                className={`px-4 sm:px-5 py-3.5 flex items-start gap-3 sm:gap-3.5 transition-colors ${
                  isNewest ? 'animate-ball-arrive bg-accent-soft/25' : 'hover:bg-surface-subtle'
                }`}
              >
                {/* Outcome chip */}
                <div className="flex flex-col items-center gap-1 shrink-0 w-10 sm:w-11">
                  <span
                    aria-label={chip.ariaLabel}
                    className={`inline-flex items-center justify-center min-w-[36px] h-9 px-2 rounded-full font-mono text-xs font-bold tabular-nums whitespace-nowrap ${
                      chip.className
                    } ${isNewest ? 'animate-chip-pop' : ''}`}
                  >
                    {chip.label}
                  </span>
                  <span className="font-mono text-[11px] font-medium text-ink-muted tabular-nums">
                    {ball.overLabel}
                  </span>
                </div>

                {/* Delivery details & commentary */}
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
                    <span className="font-medium text-ink-secondary break-words">
                      {ball.bowler} to {ball.batsman}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">Innings {ball.innings}</span>
                    {isNewest ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-status-live">Just bowled</span>
                      </>
                    ) : null}
                    {ball.ai_commentary ? (
                      <span
                        title="AI-generated commentary from ball data"
                        className="inline-flex items-center px-1.5 py-0.5 rounded bg-accent-soft/60 border border-accent/30 text-[10px] font-semibold leading-none tracking-wide text-accent-text uppercase"
                      >
                        AI
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[14px] leading-relaxed text-ink break-words">
                    {ball.ai_commentary || ball.commentary}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </section>
  );
}
