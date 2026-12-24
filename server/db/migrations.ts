import { getDb } from './connection.ts';

interface TableColumnInfo {
  name: string;
}

/**
 * Checks whether the `users` table needs to be migrated from Step 3's passwordless schema
 * (`id, display_name, created_at`) to Step 4A's auth schema
 * (`id, email, password_hash, name, role, created_at`).
 */
function migrateUsersTableIfNeeded(): void {
  const db = getDb();
  const columns = db.prepare<[], TableColumnInfo>('PRAGMA table_info(users)').all();
  const columnNames = new Set(columns.map((c) => c.name));

  // Case 1: Fresh database — create users directly with the Step 4A schema.
  if (columnNames.size === 0) {
    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        created_at TEXT NOT NULL
      );
    `);
    return;
  }

  // Case 2: Already migrated to Step 4A — ensure unique index exists and stop.
  if (
    columnNames.has('email') &&
    columnNames.has('password_hash') &&
    columnNames.has('name') &&
    columnNames.has('role')
  ) {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
      ON users(email COLLATE NOCASE)
      WHERE email IS NOT NULL;
    `);
    return;
  }

  // Case 3: Upgrade from Step 3 schema (`display_name`) cleanly while preserving IDs.
  // SQLite requires foreign_keys OFF during a table rebuild so child FKs remain valid.
  console.log('[db] Migrating users table from Step 3 schema to Step 4A auth schema...');
  db.pragma('foreign_keys = OFF');
  try {
    const rebuildUsers = db.transaction(() => {
      db.exec(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
          created_at TEXT NOT NULL
        );
      `);

      const sourceNameExpr = columnNames.has('name')
        ? 'name'
        : columnNames.has('display_name')
          ? 'display_name'
          : "'User'";

      db.exec(`
        INSERT INTO users_new (id, email, password_hash, name, role, created_at)
        SELECT id, NULL, '', ${sourceNameExpr}, 'fan', created_at
        FROM users;
      `);

      db.exec('DROP TABLE users;');
      db.exec('ALTER TABLE users_new RENAME TO users;');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email
        ON users(email COLLATE NOCASE)
        WHERE email IS NOT NULL;
      `);
    });
    rebuildUsers();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Ensures the `predictions` table has the Step 4B schema:
 * - `match_number` so looping demo matches keep historical predictions separate from current match
 * - `innings` (1 or 2)
 * - `over_number` (0-based matching `BallEvent.over`: 0 = 1st over, 19 = 20th over)
 * - `bucket` ('0-5', '6-10', '11+')
 * - `status` ('pending', 'won', 'near', 'lost')
 * - `UNIQUE(user_id, match_id, match_number, innings, over_number)`
 */
function migratePredictionsTableIfNeeded(): void {
  const db = getDb();
  const columns = db.prepare<[], TableColumnInfo>('PRAGMA table_info(predictions)').all();
  const columnNames = new Set(columns.map((c) => c.name));

  // Check whether the existing table definition already includes the `near` status and UNIQUE constraint.
  const tableSqlRow = db
    .prepare<[string], { sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get('predictions');
  const tableSql = tableSqlRow?.sql ?? '';

  // Case 1: Fresh database — create predictions directly with the Step 4B schema.
  if (columnNames.size === 0) {
    db.exec(`
      CREATE TABLE predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        match_number INTEGER NOT NULL DEFAULT 1,
        innings INTEGER NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
        over_number INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'near', 'lost')),
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE(user_id, match_id, match_number, innings, over_number),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);
    return;
  }

  // Case 2: Already upgraded to Step 4B schema.
  const hasAllColumns =
    columnNames.has('match_number') &&
    columnNames.has('innings') &&
    columnNames.has('bucket');
  const hasNearStatus = tableSql.includes("'near'");
  const hasUniqueConstraint = /UNIQUE\s*\(/i.test(tableSql);

  if (hasAllColumns && hasNearStatus && hasUniqueConstraint) {
    return;
  }

  // Case 3: Upgrade from Step 3 placeholder schema cleanly.
  console.log('[db] Migrating predictions table to Step 4B schema...');
  db.pragma('foreign_keys = OFF');
  try {
    const rebuildPredictions = db.transaction(() => {
      db.exec(`
        CREATE TABLE predictions_new (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          match_id TEXT NOT NULL,
          match_number INTEGER NOT NULL DEFAULT 1,
          innings INTEGER NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
          over_number INTEGER NOT NULL,
          bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'near', 'lost')),
          points INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          UNIQUE(user_id, match_id, match_number, innings, over_number),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
        );
      `);

      // Preserve any existing rows that already carry a valid bucket.
      const sourceBucketExpr = columnNames.has('bucket') ? 'bucket' : 'predicted_outcome';
      const sourceMatchNumberExpr = columnNames.has('match_number') ? 'match_number' : '1';
      const sourceInningsExpr = columnNames.has('innings') ? 'innings' : '1';

      db.exec(`
        INSERT OR IGNORE INTO predictions_new (
          id, user_id, match_id, match_number, innings, over_number, bucket, status, points, created_at
        )
        SELECT
          id,
          user_id,
          match_id,
          ${sourceMatchNumberExpr},
          ${sourceInningsExpr},
          over_number,
          ${sourceBucketExpr},
          status,
          points,
          created_at
        FROM predictions
        WHERE ${sourceBucketExpr} IN ('0-5', '6-10', '11+');
      `);

      db.exec('DROP TABLE predictions;');
      db.exec('ALTER TABLE predictions_new RENAME TO predictions;');
    });
    rebuildPredictions();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Runs idempotent schema migrations automatically on server startup.
 * Every statement uses IF NOT EXISTS or inspects existing columns so re-running
 * on an already-migrated database never wipes stored data.
 */
export function runMigrations(): void {
  const db = getDb();

  // 1. Ensure users table matches the Step 4A auth schema.
  migrateUsersTableIfNeeded();

  const migrate = db.transaction(() => {
    // 2. Matches table — stores summary columns plus serialized live state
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

    // 4. Chat messages table — reserved for upcoming live match chat feature.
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

    // Indexes for fast replay/pagination.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_balls_match_sequence
      ON balls(match_id, sequence);
    `);
  });

  migrate();

  // 5. Ensure predictions table matches the Step 4B schema and create its lookup indexes.
  migratePredictionsTableIfNeeded();
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_predictions_user_match
    ON predictions(user_id, match_id);
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_predictions_scoring
    ON predictions(match_id, match_number, innings, over_number, status);
  `);

  console.log('[db] Migrations complete (users, matches, balls, predictions, chat_messages).');
}
