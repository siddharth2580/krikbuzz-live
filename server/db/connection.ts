import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.ts';

/**
 * Singleton SQLite database connection managed via better-sqlite3.
 * better-sqlite3 is synchronous, fast, and ideal for a single-node server
 * where ball-by-ball writes happen on a steady timer without async race issues.
 */
let dbInstance: Database.Database | null = null;

/**
 * Resolves DATABASE_PATH to an absolute filesystem path.
 * Relative paths (like the default "./data/krikbuzz.db") are resolved against
 * the current working directory (project root).
 */
export function resolveDatabasePath(): string {
  return path.resolve(process.cwd(), config.databasePath);
}

/**
 * Returns the active SQLite connection, creating the parent folder and opening
 * the database file on first call.
 */
export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  const dbPath = resolveDatabasePath();
  const dbDir = path.dirname(dbPath);

  // Ensure the data directory exists before opening/creating the SQLite file.
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
    console.log(`[db] Created database directory: ${dbDir}`);
  }

  const db = new Database(dbPath);

  // WAL (Write-Ahead Logging) improves concurrency so history reads don't block
  // ball writes, and reduces the chance of corruption on sudden restarts.
  db.pragma('journal_mode = WAL');
  // Wait briefly instead of throwing immediately if a read/write overlaps.
  db.pragma('busy_timeout = 5000');
  // Enforce declared foreign keys (used by future predictions and chat tables).
  db.pragma('foreign_keys = ON');

  dbInstance = db;
  console.log(`[db] Connected to SQLite database at ${dbPath}`);
  return db;
}

/**
 * Cleanly closes the SQLite connection during graceful server shutdown.
 * Closing properly flushes any pending WAL frames back to the database file.
 */
export function closeDb(): void {
  if (!dbInstance) return;

  try {
    dbInstance.close();
    console.log('[db] SQLite database connection closed.');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[db] Error closing SQLite database:', message);
  } finally {
    dbInstance = null;
  }
}
