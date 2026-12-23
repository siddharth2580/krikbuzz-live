import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDb } from './connection.ts';

/** Raw row shape returned from the `users` table in SQLite. */
interface UserRow {
  id: string;
  display_name: string;
  created_at: string;
}

/** Public user representation returned by repositories and REST routes. */
export interface UserRecord {
  id: string;
  displayName: string;
  createdAt: string;
}

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

/**
 * Lazily compiled prepared statements for the `users` table.
 * Keeping statements prepared prevents SQL injection and avoids re-parsing SQL on every request.
 */
let cachedDb: Database.Database | null = null;
let selectByIdStmt: Database.Statement<[string], UserRow> | null = null;
let selectByNameStmt: Database.Statement<[string], UserRow> | null = null;
let insertUserStmt: Database.Statement<[string, string, string]> | null = null;

function getStatements() {
  const db = getDb();
  if (cachedDb !== db || !selectByIdStmt || !selectByNameStmt || !insertUserStmt) {
    cachedDb = db;
    selectByIdStmt = db.prepare<[string], UserRow>(
      'SELECT id, display_name, created_at FROM users WHERE id = ?',
    );
    selectByNameStmt = db.prepare<[string], UserRow>(
      'SELECT id, display_name, created_at FROM users WHERE display_name = ? COLLATE NOCASE',
    );
    insertUserStmt = db.prepare<[string, string, string]>(
      'INSERT INTO users (id, display_name, created_at) VALUES (?, ?, ?)',
    );
  }
  return { selectByIdStmt, selectByNameStmt, insertUserStmt };
}

/**
 * Looks up a single user by UUID. Returns null if not found.
 */
export function findUserById(id: string): UserRecord | null {
  const { selectByIdStmt } = getStatements();
  const row = selectByIdStmt.get(id);
  return row ? mapUserRow(row) : null;
}

/**
 * Looks up a user by display name (case-insensitive because the column uses COLLATE NOCASE).
 */
export function findUserByDisplayName(displayName: string): UserRecord | null {
  const { selectByNameStmt } = getStatements();
  const row = selectByNameStmt.get(displayName);
  return row ? mapUserRow(row) : null;
}

/**
 * Creates a new user or returns the existing one when the display name already exists.
 * Returns `{ user, created }` so the API route can send 201 (new) or 200 (existing).
 */
export function createOrGetUser(displayName: string): { user: UserRecord; created: boolean } {
  const { selectByNameStmt, insertUserStmt } = getStatements();

  const existing = selectByNameStmt.get(displayName);
  if (existing) {
    return { user: mapUserRow(existing), created: false };
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  try {
    insertUserStmt.run(id, displayName, createdAt);
    return {
      user: { id, displayName, createdAt },
      created: true,
    };
  } catch (err) {
    // Handle a simultaneous signup with the same display name gracefully.
    const sqliteErr = err as { code?: string };
    if (sqliteErr?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      const winner = selectByNameStmt.get(displayName);
      if (winner) {
        return { user: mapUserRow(winner), created: false };
      }
    }
    throw err;
  }
}
