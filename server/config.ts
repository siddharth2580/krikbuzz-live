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

/**
 * Centralized runtime configuration.
 * All tunables and future secrets come strictly from environment variables.
 */
export const config = {
  port: parsePositiveInt(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  demoMatchId: 'demo',
  demoBallIntervalMs: parsePositiveInt(process.env.DEMO_BALL_INTERVAL_MS, 3000),
  maxBallHistory: parsePositiveInt(process.env.MAX_BALL_HISTORY, 300),
  /** Number of recent balls loaded from SQLite on server restart. */
  restoreBallLimit: 500,
  /** Path to the SQLite database file (relative to project root or absolute). */
  databasePath: process.env.DATABASE_PATH?.trim() || './data/krikbuzz.db',
  totalOvers: 20,
  maxWickets: 10,
  ballsPerOver: 6,
  allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
  wsPath: '/ws',
  wsHeartbeatMs: 30_000,
} as const;
