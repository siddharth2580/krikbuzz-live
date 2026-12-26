/**
 * Per-user sliding-window rate limiter for "Ask the Match".
 * Allows at most 5 questions in any rolling 60-second window.
 */
const WINDOW_MS = 60_000;
const MAX_QUESTIONS_PER_WINDOW = 5;

const timestampsByUser = new Map<string, number[]>();

export interface AskRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Checks whether `userId` may ask a question right now.
 * Records `now` immediately when allowed so parallel requests cannot bypass the cap.
 */
export function checkAndConsumeAskRateLimit(
  userId: string,
  now: number = Date.now(),
): AskRateLimitResult {
  const cutoff = now - WINDOW_MS;
  const existing = timestampsByUser.get(userId);
  const recent = existing ? existing.filter((ts) => ts > cutoff) : [];

  if (recent.length >= MAX_QUESTIONS_PER_WINDOW) {
    timestampsByUser.set(userId, recent);
    const retryAfterMs = Math.max(1, recent[0] + WINDOW_MS - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  recent.push(now);
  timestampsByUser.set(userId, recent);

  if (timestampsByUser.size > 1000) {
    for (const [id, list] of timestampsByUser.entries()) {
      const latest = list[list.length - 1] ?? 0;
      if (latest <= cutoff) {
        timestampsByUser.delete(id);
      }
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/** Clears tracked rate-limit timestamps (used by automated tests). */
export function resetAskRateLimiter(): void {
  timestampsByUser.clear();
}
