import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { CheckCircle2, Lock, Target, Trophy } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import type {
  BallEvent,
  MatchState,
  MyPredictionsResponse,
  PredictionBucket,
  PredictionRecord,
  ScoredPredictionEvent,
} from '../types.ts';

interface PredictCardProps {
  matchId: string;
  match: MatchState | null;
  latestBall: BallEvent | null;
  lastPredictionResult: ScoredPredictionEvent | null;
  onNavigateLogin: (event: MouseEvent<HTMLAnchorElement>) => void;
}

const BUCKETS: { value: PredictionBucket; label: string; ariaLabel: string; hint: string }[] = [
  { value: '0-5', label: '0-5', ariaLabel: 'Predict 0 to 5 runs', hint: 'Quiet over' },
  { value: '6-10', label: '6-10', ariaLabel: 'Predict 6 to 10 runs', hint: 'Steady over' },
  { value: '11+', label: '11+', ariaLabel: 'Predict 11 or more runs', hint: 'Big over' },
];

/**
 * Over-by-over prediction card rendered on the Live Match page (`#predict`).
 *
 * Uses 0-based `over` values when talking to the backend (matching `BallEvent.over`),
 * and displays friendly 1-based labels in the UI (`Over {openOver + 1}`).
 */
export function PredictCard({
  matchId,
  match,
  latestBall,
  lastPredictionResult,
  onNavigateLogin,
}: PredictCardProps) {
  const { token, user } = useAuth();
  const [data, setData] = useState<MyPredictionsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resultFlash, setResultFlash] = useState<ScoredPredictionEvent | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const fetchMyPredictions = useCallback(async () => {
    if (!token || !user) {
      setData(null);
      setErrorMessage(null);
      setIsLoading(false);
      return;
    }

    setIsLoading((prev) => (data === null ? true : prev));
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(body.error ?? 'Could not load predictions.');
        return;
      }
      const json = (await res.json()) as MyPredictionsResponse;
      setData(json);
      setErrorMessage(null);
    } catch {
      setErrorMessage('Network error while loading predictions.');
    } finally {
      setIsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, token, user]);

  // Refetch on login/logout, match loop, innings switch, or when any ball starts a new over.
  const latestBallOverKey = latestBall
    ? `${latestBall.innings}-${latestBall.over}-${latestBall.ballInOver}`
    : 'none';
  const matchKey = match
    ? `${match.matchNumber}-${match.innings}-${Math.floor(match.legalBalls / 6)}`
    : 'loading';

  useEffect(() => {
    void fetchMyPredictions();
  }, [fetchMyPredictions, matchKey, latestBallOverKey]);

  // Show a short animated points banner when WebSocket pushes a result for the logged-in user.
  useEffect(() => {
    if (!lastPredictionResult || !user || lastPredictionResult.userId !== user.id) {
      return;
    }
    setResultFlash(lastPredictionResult);
    void fetchMyPredictions();

    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setResultFlash(null);
    }, 6500);
  }, [fetchMyPredictions, lastPredictionResult, user]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const handlePredict = async (bucket: PredictionBucket) => {
    if (!token || !data || data.state !== 'open' || data.openOver === null || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: data.innings,
          over: data.openOver,
          bucket,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as PredictionRecord & { error?: string };
      if (!res.ok) {
        setErrorMessage(body.error ?? 'Could not save prediction.');
        // Refresh in case the over just locked while the user was clicking.
        if (res.status === 409) {
          void fetchMyPredictions();
        }
        return;
      }

      setData((prev) =>
        prev
          ? {
              ...prev,
              predictions: [body, ...prev.predictions.filter((p) => p.id !== body.id)],
            }
          : prev,
      );
    } catch {
      setErrorMessage('Network error while saving prediction.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const openOver = data?.openOver ?? null;
  const openOverLabel = openOver !== null ? `Over ${openOver + 1}` : null;

  const existingPickForOpenOver =
    data && openOver !== null
      ? data.predictions.find(
          (p) => p.innings === data.innings && p.over === openOver,
        ) ?? null
      : null;

  const recentScoredPredictions = data
    ? data.predictions.filter((p) => p.status !== 'pending').slice(0, 3)
    : [];

  return (
    <section
      id="predict"
      aria-labelledby="predict-heading"
      className="scroll-mt-20 bg-surface border border-line rounded-2xl p-4 sm:p-5 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Target className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <h2 id="predict-heading" className="text-sm sm:text-base font-bold text-ink">
            Predict Next Over
          </h2>
        </div>

        {user && data ? (
          data.state === 'open' && openOverLabel ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-accent-soft/60 border border-accent/40 text-xs font-semibold text-accent-text whitespace-nowrap">
              {openOverLabel} Open
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-surface-raised border border-line-strong text-xs font-medium text-ink-muted whitespace-nowrap">
              <Lock className="w-3 h-3" aria-hidden="true" />
              Locked
            </span>
          )
        ) : null}
      </div>

      <p className="mt-1 text-xs text-ink-muted">
        Total runs including extras. Exact <span className="text-ink-secondary font-medium">+10</span>{' '}
        · Adjacent <span className="text-ink-secondary font-medium">+3</span> · Miss{' '}
        <span className="text-ink-secondary font-medium">0</span>
      </p>

      {/* Short animated banner shown immediately when an over is scored */}
      {resultFlash ? (
        <div
          role="status"
          aria-live="polite"
          className={`mt-3 px-3.5 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 animate-ball-arrive ${
            resultFlash.status === 'won'
              ? 'bg-accent-soft/60 border-accent/50 text-accent-text'
              : resultFlash.status === 'near'
                ? 'bg-warn-bg border-warn-border text-warn-text'
                : 'bg-surface-subtle border-line-strong text-ink-secondary'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Trophy className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Over {resultFlash.over + 1}:{' '}
              {resultFlash.status === 'won'
                ? 'Exact bucket!'
                : resultFlash.status === 'near'
                  ? 'Adjacent bucket!'
                  : 'No points this over'}
            </span>
          </span>
          <span className="font-mono font-bold whitespace-nowrap">
            {resultFlash.points > 0 ? `+${resultFlash.points}` : '0'} pts
          </span>
        </div>
      ) : null}

      {/* State 1: Not logged in */}
      {!user ? (
        <div className="mt-4 p-4 rounded-xl bg-surface-subtle border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs sm:text-sm text-ink-secondary">
            Pick whether the next over goes for 0-5, 6-10, or 11+ runs and climb the leaderboard.
          </p>
          <a
            href="/login"
            onClick={onNavigateLogin}
            className="min-h-[44px] px-4 rounded-lg inline-flex items-center justify-center text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover transition-colors duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Log in to predict
          </a>
        </div>
      ) : isLoading && !data ? (
        /* State 2: Initial loading */
        <div className="mt-4 grid grid-cols-3 gap-2.5" aria-busy="true" aria-label="Loading prediction options">
          {BUCKETS.map((b) => (
            <div
              key={b.value}
              className="h-[60px] rounded-xl bg-surface-subtle border border-line animate-pulse"
            />
          ))}
        </div>
      ) : (
        /* State 3: Logged in with loaded or refreshing prediction state */
        <div className="mt-4">
          {errorMessage ? (
            <div
              role="alert"
              className="mb-3 px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs text-warn-text flex items-center justify-between gap-2"
            >
              <span className="min-w-0 break-words">{errorMessage}</span>
              <button
                type="button"
                onClick={() => void fetchMyPredictions()}
                className="text-xs font-semibold text-ink underline underline-offset-2 shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : null}

          {data?.state === 'open' && openOverLabel ? (
            <p className="mb-2.5 text-xs font-medium text-ink-secondary">
              {existingPickForOpenOver ? (
                <span className="inline-flex items-center gap-1.5 text-accent-text">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  Your pick for {openOverLabel}:{' '}
                  <strong className="font-mono">{existingPickForOpenOver.bucket}</strong> runs
                </span>
              ) : (
                <span>
                  Predicting runs in <strong className="text-ink">{openOverLabel}</strong> (Innings{' '}
                  {data.innings})
                </span>
              )}
            </p>
          ) : (
            <div className="mb-2.5 px-3 py-2 rounded-lg bg-surface-subtle border border-line text-xs text-ink-muted flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                Predictions are locked until the next innings or match begins.
              </span>
            </div>
          )}

          <div
            role="group"
            aria-label={openOverLabel ? `Run buckets for ${openOverLabel}` : 'Run buckets (locked)'}
            className="grid grid-cols-3 gap-2.5"
          >
            {BUCKETS.map((bucket) => {
              const isSelected = existingPickForOpenOver?.bucket === bucket.value;
              const isDisabled =
                !data ||
                data.state !== 'open' ||
                openOver === null ||
                Boolean(existingPickForOpenOver) ||
                isSubmitting;

              return (
                <button
                  key={bucket.value}
                  type="button"
                  disabled={isDisabled}
                  aria-pressed={isSelected}
                  aria-label={
                    openOverLabel
                      ? `${bucket.ariaLabel} for ${openOverLabel}`
                      : `${bucket.ariaLabel} (locked)`
                  }
                  onClick={() => void handlePredict(bucket.value)}
                  className={`min-h-[56px] px-2 py-2.5 rounded-xl border text-center transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent flex flex-col items-center justify-center gap-0.5 ${
                    isSelected
                      ? 'bg-accent-soft/70 border-accent text-accent-text shadow-sm'
                      : isDisabled
                        ? 'bg-surface-subtle/60 border-line text-ink-muted opacity-60 cursor-not-allowed'
                        : 'bg-surface-subtle border-line-strong text-ink hover:bg-surface-raised hover:border-accent/60 active:scale-[0.98] cursor-pointer'
                  }`}
                >
                  <span className="font-mono text-base sm:text-lg font-bold leading-none">
                    {bucket.label}
                  </span>
                  <span className="text-[11px] leading-tight text-ink-muted">
                    {isSelected ? 'Picked' : bucket.hint}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Compact history of the user's recent scored results (or empty hint) */}
          <div className="mt-4 pt-3 border-t border-line">
            {recentScoredPredictions.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Recent Results
                </p>
                <ul className="flex flex-col gap-1">
                  {recentScoredPredictions.map((pred) => (
                    <li
                      key={pred.id}
                      className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg bg-surface-subtle"
                    >
                      <span className="text-ink-secondary min-w-0 truncate">
                        Ov {pred.over + 1} · Pick{' '}
                        <span className="font-mono font-semibold text-ink">{pred.bucket}</span>
                      </span>
                      <span
                        className={`font-mono font-semibold whitespace-nowrap ${
                          pred.status === 'won'
                            ? 'text-accent-text'
                            : pred.status === 'near'
                              ? 'text-warn-text'
                              : 'text-ink-muted'
                        }`}
                      >
                        {pred.points > 0 ? `+${pred.points}` : '0'} pts
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : data && data.predictions.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No predictions yet for this match. Pick a bucket before the next over starts.
              </p>
            ) : (
              <p className="text-xs text-ink-muted">
                Your pick is locked in — points post as soon as all 6 legal balls finish.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
