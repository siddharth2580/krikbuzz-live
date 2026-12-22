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
      className="bg-white border border-slate-200 rounded-2xl overflow-hidden"
    >
      {/* Header with functional filter segmented control */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Ball-by-Ball Commentary</h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {balls.length > 0
              ? `Showing ${filteredBalls.length} of ${balls.length} recent deliveries · newest first`
              : 'Waiting for live deliveries'}
          </p>
        </div>

        <div
          role="group"
          aria-label="Filter deliveries"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto"
        >
          {FILTER_OPTIONS.map((option) => {
            const active = filter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => setFilter(option.id)}
                aria-pressed={active}
                className={`px-3 py-1.5 min-h-[36px] sm:min-h-[32px] text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 cursor-pointer ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Compact color key rendered as clean unboxed inline legend */}
      <div className="px-5 py-2.5 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-blue-600" aria-hidden="true" />
          Four
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-600" aria-hidden="true" />
          Six
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-rose-600" aria-hidden="true" />
          Wicket
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-orange-500" aria-hidden="true" />
          Wide / No-ball
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-slate-300" aria-hidden="true" />
          Dot
        </span>
      </div>

      {/* Feed rows */}
      {isInitialLoading ? (
        <div className="divide-y divide-slate-100">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="px-5 py-4 flex items-start gap-3.5 animate-pulse">
              <div className="w-10 h-10 rounded-full bg-slate-200 shrink-0" />
              <div className="flex-1 space-y-2 pt-1">
                <div className="h-3.5 w-32 bg-slate-200 rounded" />
                <div className="h-4 w-3/4 bg-slate-100 rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredBalls.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="text-sm font-medium text-slate-800">
            {balls.length === 0 ? 'No balls bowled yet' : 'No deliveries match this filter'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {balls.length === 0
              ? 'New deliveries arrive automatically every 3 seconds.'
              : 'Switch back to All to see every delivery in the feed.'}
          </p>
          {filter !== 'all' ? (
            <button
              type="button"
              onClick={() => setFilter('all')}
              className="mt-4 px-4 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors cursor-pointer"
            >
              Show all deliveries
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="divide-y divide-slate-100" aria-live="polite" aria-relevant="additions">
          {filteredBalls.map((ball) => {
            const chip = getBallChipMeta(ball);
            const isNewest = ball.id === latestBallId;
            return (
              <li
                key={ball.id}
                className={`px-5 py-3.5 flex items-start gap-3.5 transition-colors ${
                  isNewest ? 'animate-ball-arrive bg-emerald-50/40' : 'hover:bg-slate-50/70'
                }`}
              >
                {/* Outcome chip */}
                <div className="flex flex-col items-center gap-1 shrink-0 w-11">
                  <span
                    aria-label={chip.ariaLabel}
                    className={`inline-flex items-center justify-center min-w-[36px] h-9 px-2 rounded-full font-mono text-xs font-bold tabular-nums whitespace-nowrap ${
                      chip.className
                    } ${isNewest ? 'animate-chip-pop' : ''}`}
                  >
                    {chip.label}
                  </span>
                  <span className="font-mono text-[11px] font-medium text-slate-500 tabular-nums">
                    {ball.overLabel}
                  </span>
                </div>

                {/* Delivery details & commentary */}
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">
                      {ball.bowler} to {ball.batsman}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Innings {ball.innings}
                    </span>
                    {isNewest ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-emerald-700">Just bowled</span>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[14px] leading-relaxed text-slate-900">
                    {ball.commentary}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
