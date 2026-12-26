import { useEffect, useState, type FormEvent, type MouseEvent } from 'react';
import { Loader2, Send, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

interface AskTheMatchCardProps {
  matchId: string;
  onNavigateLogin: (event: MouseEvent<HTMLAnchorElement>) => void;
}

const MIN_QUESTION_CHARS = 3;
const MAX_QUESTION_CHARS = 200;

const EXAMPLE_QUESTIONS = [
  'Who is the top scorer?',
  'How many sixes so far?',
  'What is the run rate?',
] as const;

/**
 * Grounded "Ask the Match" Q&A card rendered on the Live Match page (`#ask`).
 *
 * All answers come from POST /api/matches/:id/ask, which grounds Gemini solely on
 * SQL-computed match facts and verifies every number before returning `{ answer }`.
 * Handles loading, error, rate-limit countdown, empty, and "Log in to ask" states.
 */
export function AskTheMatchCard({ matchId, onNavigateLogin }: AskTheMatchCardProps) {
  const { token, user } = useAuth();
  const [question, setQuestion] = useState('');
  const [lastQuestion, setLastQuestion] = useState<string | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState(0);

  // Tick down the 429 rate-limit countdown once per second.
  useEffect(() => {
    if (retryAfterSeconds <= 0) return;
    const timer = window.setTimeout(() => {
      setRetryAfterSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [retryAfterSeconds]);

  const submitQuestion = async (rawQuestion: string) => {
    if (!token || !user || isLoading || retryAfterSeconds > 0) return;

    const trimmed = rawQuestion.trim();
    if (trimmed.length < MIN_QUESTION_CHARS || trimmed.length > MAX_QUESTION_CHARS) {
      setErrorMessage(
        `Please enter a question between ${MIN_QUESTION_CHARS} and ${MAX_QUESTION_CHARS} characters.`,
      );
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);
    setLastQuestion(trimmed);
    setAnswer(null);

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: trimmed }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        answer?: string;
        error?: string;
        retryAfterSeconds?: number;
      };

      if (res.status === 429) {
        const wait =
          typeof body.retryAfterSeconds === 'number' && body.retryAfterSeconds > 0
            ? Math.ceil(body.retryAfterSeconds)
            : 60;
        setRetryAfterSeconds(wait);
        setAnswer(null);
        return;
      }

      if (!res.ok) {
        setErrorMessage(body.error ?? 'Could not get an answer right now. Please try again.');
        return;
      }

      setAnswer(body.answer ?? "I don't have that information in this match's data.");
      setQuestion('');
    } catch {
      setErrorMessage('Network error while asking about the match. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  const handleChipClick = (chipText: string) => {
    setErrorMessage(null);
    setQuestion(chipText);
    if (token && user && !isLoading && retryAfterSeconds <= 0) {
      void submitQuestion(chipText);
    }
  };

  return (
    <section
      id="ask"
      aria-labelledby="ask-the-match-heading"
      className="scroll-mt-20 bg-surface border border-line rounded-2xl p-4 sm:p-5 min-w-0 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-line">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
          <h2 id="ask-the-match-heading" className="text-sm sm:text-base font-bold text-ink">
            Ask the Match
          </h2>
        </div>
        <span className="text-[11px] font-medium text-ink-muted whitespace-nowrap">
          Verified live stats
        </span>
      </div>

      {/* 3 quick-ask example chips (all 44px touch targets) */}
      <div className="flex flex-wrap gap-2" aria-label="Example questions">
        {EXAMPLE_QUESTIONS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={isLoading || retryAfterSeconds > 0}
            onClick={() => handleChipClick(chip)}
            className="min-h-[44px] px-3.5 rounded-xl bg-surface-subtle hover:bg-surface-raised border border-line hover:border-line-strong text-xs sm:text-sm font-medium text-ink-secondary hover:text-ink transition-colors duration-150 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Answer / Loading / Empty area announced politely to screen readers */}
      <div
        aria-live="polite"
        aria-relevant="additions text"
        className="min-h-[104px] rounded-xl bg-surface-subtle border border-line p-3.5 flex flex-col justify-center gap-2.5"
      >
        {isLoading ? (
          <div className="flex items-center gap-2.5 text-sm text-ink-secondary">
            <Loader2 className="w-4 h-4 text-accent animate-spin shrink-0" aria-hidden="true" />
            <span>Checking verified match data...</span>
          </div>
        ) : answer && lastQuestion ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex justify-end">
              <p className="max-w-[88%] rounded-xl px-3.5 py-2 bg-accent-soft/50 border border-accent/40 text-sm text-ink break-words">
                {lastQuestion}
              </p>
            </div>
            <div className="flex justify-start">
              <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 bg-surface-raised border border-line-strong text-sm leading-relaxed text-ink break-words">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-accent-soft/60 border border-accent/30 text-[10px] font-semibold uppercase tracking-wide text-accent-text">
                    AI
                  </span>
                  <span className="text-[11px] text-ink-muted">Match facts</span>
                </div>
                <p>{answer}</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-center py-2">
            <p className="text-sm font-medium text-ink-secondary">
              Ask a question about this live match
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              Answers are strictly grounded in live scoreboard, batting, bowling, and recent ball data.
            </p>
          </div>
        )}
      </div>

      {/* Rate-limit countdown banner */}
      {retryAfterSeconds > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs font-medium text-warn-text"
        >
          Limit reached (5 questions per minute). Try again in {retryAfterSeconds}s.
        </div>
      ) : null}

      {/* Error banner */}
      {errorMessage ? (
        <div
          role="alert"
          className="px-3 py-2 rounded-lg bg-warn-bg border border-warn-border text-xs text-warn-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Input form or login CTA */}
      <div className="pt-2 border-t border-line">
        {!user ? (
          <div className="p-3 rounded-xl bg-surface-subtle border border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-ink-secondary">
              Sign in to ask questions about live match stats.
            </p>
            <a
              href="/login"
              onClick={onNavigateLogin}
              className="min-h-[44px] px-4 rounded-lg inline-flex items-center justify-center text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover transition-colors duration-150 active:scale-[0.98] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Log in to ask
            </a>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-1.5">
            <label htmlFor="ask-match-input" className="sr-only">
              Ask a question about the match
            </label>
            <div className="flex items-stretch gap-2">
              <input
                id="ask-match-input"
                type="text"
                value={question}
                maxLength={MAX_QUESTION_CHARS}
                disabled={isLoading}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                placeholder="Ask about score, run rate, sixes, bowlers..."
                autoComplete="off"
                className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-surface-subtle border border-line-strong text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/30 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={
                  isLoading ||
                  retryAfterSeconds > 0 ||
                  question.trim().length < MIN_QUESTION_CHARS
                }
                className="min-h-[44px] min-w-[44px] px-4 rounded-xl inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-white bg-accent-strong hover:bg-accent-hover transition-colors duration-150 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{isLoading ? 'Asking...' : 'Ask'}</span>
              </button>
            </div>
            <div className="flex items-center justify-between text-[11px] text-ink-muted px-1">
              <span>{MIN_QUESTION_CHARS}–{MAX_QUESTION_CHARS} characters · 5 questions/min</span>
              <span
                aria-label={`${question.length} of ${MAX_QUESTION_CHARS} characters`}
                className={`font-mono ${
                  question.length >= MAX_QUESTION_CHARS ? 'text-warn-text' : 'text-ink-muted'
                }`}
              >
                {question.length}/{MAX_QUESTION_CHARS}
              </span>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
