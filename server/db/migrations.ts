import { getDb } from './connection.ts';

/**
 * Runs idempotent schema migrations automatically on server startup.
 * Every statement uses CREATE TABLE/INDEX IF NOT EXISTS, so running this on
 * an existing database is safe and never wipes stored data.
 *
 * Tables created:
 * - users: Lightweight player identities (no passwords in this step).
 * - matches: Match metadata plus a state_json snapshot for seamless restart recovery.
 * - balls: Full immutable ball-by-ball history for persistence & pagination.
 * - predictions: Reserved for a later step (created now so schema is ready).
 * - chat_messages: Reserved for a later step (created now so schema is ready).
 */
export function runMigrations(): void {
  const db = getDb();

  const migrate = db.transaction(() => {
    // 1. Users table — display_name is unique case-insensitively (COLLATE NOCASE).
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        created_at TEXT NOT NULL
      );
    `);

    // 2. Matches table — stores required summary columns plus serialized live state
    //    so striker, non-striker, bowler figures, and target survive server restarts.
    db.exec(`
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

    // 3. Balls table — one row per simulated delivery, linked to matches.id.
    db.exec(`
      CREATE TABLE IF NOT EXISTS balls (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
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
        created_at TEXT NOT NULL,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);

    // 4. Predictions table — reserved for upcoming over-prediction feature.
    db.exec(`
      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        over_number INTEGER NOT NULL,
        predicted_outcome TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'lost')),
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);

    // 5. Chat messages table — reserved for upcoming live match chat feature.
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        message TEXT NOT NULL,
        is_flagged INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);

    // Indexes for fast paginated ball history and per-user prediction lookups.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_sequence
      ON balls(match_id, sequence);
    `);

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_predictions_user_match
      ON predictions(user_id, match_id);
    `);
  });

  migrate();
  console.log('[db] Migrations complete (users, matches, balls, predictions, chat_messages).');
}
