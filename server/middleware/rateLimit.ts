import type { NextFunction, Request, Response } from 'express';

interface RateLimitOptions {
  /** Time window in milliseconds (e.g. 60_000 for 1 minute). */
  windowMs: number;
  /** Maximum number of allowed requests per IP inside the window. */
  maxRequests: number;
  /** Error message returned with HTTP 429. */
  message?: string;
}

const MAX_TRACKED_IPS = 10_000;

/**
 * Creates a lightweight in-memory sliding-window rate limiter keyed by client IP.
 * Suitable for protecting public write routes like POST /users without extra dependencies.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    maxRequests,
    message = 'Too many requests. Please try again shortly.',
  } = options;

  const hitsByIp = new Map<string, number[]>();
  let lastPruneAt = Date.now();

  /**
   * Removes expired timestamps so memory usage stays bounded over long server uptimes.
   */
  function pruneExpired(now: number): void {
    const cutoff = now - windowMs;
    for (const [ip, timestamps] of hitsByIp.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        hitsByIp.delete(ip);
      } else {
        hitsByIp.set(ip, active);
      }
    }
    lastPruneAt = now;
  }

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();

    // Periodically clean up stale entries (or if the map grows unusually large).
    if (now - lastPruneAt > windowMs || hitsByIp.size > MAX_TRACKED_IPS) {
      pruneExpired(now);
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const cutoff = now - windowMs;
    const recentHits = (hitsByIp.get(clientIp) ?? []).filter((ts) => ts > cutoff);

    if (recentHits.length >= maxRequests) {
      const oldestHit = recentHits[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestHit + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: message,
        retryAfterSeconds,
      });
      return;
    }

    recentHits.push(now);
    hitsByIp.set(clientIp, recentHits);
    next();
  };
}
