import crypto from 'node:crypto';
import dotenv from 'dotenv';

// Load environment variables from a local .env file if one exists.
// In production hosts (e.g. Cloud Run, Railway, Render), env vars are injected directly.
dotenv.config();

/**
 * Helper to parse positive integers from environment variables safely.
 * Falls back to the provided default when unset or invalid.
 */
function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Parse a comma-separated list of allowed CORS origins from ALLOWED_ORIGINS.
 */
function parseOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

const nodeEnv = process.env.NODE_ENV || 'development';

/**
 * Resolves JWT_SECRET from environment variables.
 * - Production: strictly requires JWT_SECRET to avoid insecure deployments.
 * - Development/test: falls back to a random per-process secret (never a static hardcoded string)
 *   so the app runs cleanly in preview while warning that restarts invalidate tokens.
 */
function resolveJwtSecret(): string {
  const raw = process.env.JWT_SECRET?.trim();
  if (raw && raw.length >= 16) {
    return raw;
  }
  if (raw && raw.length > 0 && nodeEnv !== 'production') {
    return raw;
  }
  if (nodeEnv === 'production') {
    throw new Error('JWT_SECRET environment variable (min 16 characters) is required in production.');
  }
  console.warn(
    '[config] JWT_SECRET not set; using an ephemeral random secret for this process. Set JWT_SECRET in .env to persist logins across restarts.',
  );
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Centralized runtime configuration.
 * All tunables and secrets come strictly from environment variables.
 */
export const config = {
  port: parsePositiveInt(process.env.PORT, 3000),
  nodeEnv,
  demoMatchId: 'demo',
  demoBallIntervalMs: parsePositiveInt(process.env.DEMO_BALL_INTERVAL_MS, 3000),
  maxBallHistory: parsePositiveInt(process.env.MAX_BALL_HISTORY, 300),
  /** Maximum balls returned by GET /api/matches/:id/balls?since=<seq> and WS replay. */
  maxBallsSinceLimit: 5000,
  /** Number of recent balls loaded from SQLite on server restart. */
  restoreBallLimit: 500,
  /** Path to the SQLite database file (relative to project root or absolute). */
  databasePath: process.env.DATABASE_PATH?.trim() || './data/krikbuzz.db',
  /** Signing secret for JWT tokens. */
  jwtSecret: resolveJwtSecret(),
  /** JWT lifetime (7 days as required). */
  jwtExpiresIn: '7d' as const,
  /** bcrypt work factor for password hashing. */
  bcryptSaltRounds: 10,
  /** Optional admin seed credentials read exclusively from environment variables. */
  adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  totalOvers: 20,
  maxWickets: 10,
  ballsPerOver: 6,
  allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
  wsPath: '/ws',
  wsHeartbeatMs: 30_000,
} as const;
