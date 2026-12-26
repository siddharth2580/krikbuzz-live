import { withTransaction } from './connection.ts';

/**
 * Runs idempotent PostgreSQL schema migrations automatically on server startup.
 *
 * Every DDL statement uses `CREATE TABLE IF NOT EXISTS` or `CREATE INDEX IF NOT EXISTS`,
 * so restarting the server against an existing database preserves all stored records.
 *
 * Schema notes:
 * - `users.email` is stored trimmed and lowercase, with both a `UNIQUE` column constraint
 *   and a functional unique index on `LOWER(TRIM(email))` for defense-in-depth.
 * - `balls` enforces `UNIQUE(match_id, sequence)` so ball sequence numbers never duplicate,
 *   plus indexes on `match_id`, `sequence`, and `(match_id, sequence)` for fast replay.
 * - `predictions` enforces `UNIQUE(user_id, match_id, match_number, innings, over_number)`.
 *   `match_number` is part of the uniqueness key because the always-live demo match reuses
 *   `match_id = 'demo'` when it loops; including `match_number` lets match #2 start fresh
 *   while preserving historical match #1 rows for `?scope=all`.
 * - `over_number` is 0-based to match `BallEvent.over` (0 = 1st over, 19 = 20th over).
 * - `is_legal` and `is_wicket` use `INTEGER` (0/1) and timestamps use ISO `TEXT` to match
 *   the original schema cleanly.
 */
export async function runMigrations(): Promise<void> {
  await withTransaction(async (client) => {
    // 1. Users table — auth accounts with bcrypt hashes and server-enforced roles.
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        created_at TEXT NOT NULL
      );
    `);

    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
      ON users (LOWER(TRIM(email)));
    `);

    // 2. Matches table — summary columns plus serialized live state_json
    //    so striker, non-striker, bowler figures, and target survive restarts.
    await client.query(`
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        match_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        innings INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        state_json TEXT
      );
    `);

    // 3. Balls table — one row per simulated delivery, unique per (match_id, sequence).
    await client.query(`
      CREATE TABLE IF NOT EXISTS balls (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        innings INTEGER NOT NULL,
        over INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        batsman TEXT NOT NULL,
        bowler TEXT NOT NULL,
        runs INTEGER NOT NULL,
        extras TEXT NOT NULL,
        extra_runs INTEGER NOT NULL,
        total_runs INTEGER NOT NULL,
        is_legal INTEGER NOT NULL,
        is_wicket INTEGER NOT NULL,
        wicket_type TEXT,
        dismissed_batsman TEXT,
        commentary TEXT NOT NULL,
        ai_commentary TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (match_id, sequence)
      );
    `);

    // Backfill column cleanly for databases created before Step 6A.
    await client.query(`
      ALTER TABLE balls
      ADD COLUMN IF NOT EXISTS ai_commentary TEXT;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_id
      ON balls (match_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_seq
      ON balls (sequence);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_sequence
      ON balls (match_id, sequence);
    `);

    // 4. Predictions table — one prediction per fan per over (per match instance & innings).
    await client.query(`
      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        match_number INTEGER NOT NULL DEFAULT 1,
        innings INTEGER NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
        over_number INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'near', 'lost')),
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, match_id, match_number, innings, over_number)
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_predictions_user_match
      ON predictions (user_id, match_id);
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_predictions_scoring
      ON predictions (match_id, match_number, innings, over_number, status);
    `);

    // 5. Chat messages table — moderated fan chat persisted per match.
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created
      ON chat_messages (match_id, created_at);
    `);
  });

  console.log('[db] Migrations complete (users, matches, balls, predictions, chat_messages).');
}
