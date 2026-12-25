/**
 * Per-user sliding-window rate limiter for fan chat.
 * Allows at most 5 messages in any rolling 10-second window.
 *
 * Why sliding window (instead of fixed bucket)?
 * A fixed 10s bucket lets a user burst 10 messages across a boundary (5 at 9.9s, 5 at 10.1s).
 * Storing recent send timestamps per user guarantees strict smoothing: at most 5 in any 10s.
 */
const WINDOW_MS = 10_000;
const MAX_MESSAGES_PER_WINDOW = 5;

const timestampsByUser = new Map<string, number[]>();

export interface ChatRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Checks whether `userId` may post a message right now.
 * If allowed, records `now` immediately so rapid parallel requests cannot slip past the cap
 * or overwhelm the Gemini moderation endpoint.
 */
export function checkAndConsumeChatRateLimit(
  userId: string,
  now: number = Date.now(),
): ChatRateLimitResult {
  const cutoff = now - WINDOW_MS;
  const existing = timestampsByUser.get(userId);
  const recent = existing ? existing.filter((ts) => ts > cutoff) : [];

  if (recent.length >= MAX_MESSAGES_PER_WINDOW) {
    // Keep pruned timestamps and tell the client how many seconds until the oldest slot frees up.
    timestampsByUser.set(userId, recent);
    const retryAfterMs = Math.max(1, recent[0] + WINDOW_MS - now);
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  recent.push(now);
  timestampsByUser.set(userId, recent);

  // Light housekeeping when the map grows large so inactive users never leak memory.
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

/**
 * Clears all tracked rate-limit windows (used by automated tests for isolation).
 */
export function resetChatRateLimiter(): void {
  timestampsByUser.clear();
}
