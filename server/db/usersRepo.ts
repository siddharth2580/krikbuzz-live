import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { PublicUser, UserRole } from '../types.ts';
import { getDb } from './connection.ts';

/** Full internal row shape returned from SQLite (includes password_hash). */
interface UserRow {
  id: string;
  email: string | null;
  password_hash: string;
  name: string;
  role: UserRole;
  created_at: string;
}

/** Internal user record used only by auth services (never serialized to HTTP responses). */
export interface InternalUserRecord extends PublicUser {
  passwordHash: string;
  createdAt: string;
}

function mapRowToInternal(row: UserRow): InternalUserRecord {
  return {
    id: row.id,
    email: (row.email ?? '').toLowerCase(),
    passwordHash: row.password_hash,
    name: row.name,
    role: row.role === 'admin' ? 'admin' : 'fan',
    createdAt: row.created_at,
  };
}

/**
 * Strips `passwordHash` and timestamps so API responses never leak sensitive fields.
 */
export function toPublicUser(user: InternalUserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
}

/**
 * Lazily compiled prepared statements for the `users` table.
 * Re-prepares automatically if tests swap to a new SQLite database connection.
 */
let cachedDb: Database.Database | null = null;
let selectByIdStmt: Database.Statement<[string], UserRow> | null = null;
let selectByEmailStmt: Database.Statement<[string], UserRow> | null = null;
let insertUserStmt: Database.Statement<[string, string, string, string, UserRole, string]> | null =
  null;
let promoteAdminStmt: Database.Statement<[string, string, string]> | null = null;

function getStatements() {
  const db = getDb();
  if (
    cachedDb !== db ||
    !selectByIdStmt ||
    !selectByEmailStmt ||
    !insertUserStmt ||
    !promoteAdminStmt
  ) {
    cachedDb = db;
    selectByIdStmt = db.prepare<[string], UserRow>(
      'SELECT id, email, password_hash, name, role, created_at FROM users WHERE id = ?',
    );
    selectByEmailStmt = db.prepare<[string], UserRow>(
      'SELECT id, email, password_hash, name, role, created_at FROM users WHERE email = ? COLLATE NOCASE',
    );
    insertUserStmt = db.prepare<[string, string, string, string, UserRole, string]>(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    promoteAdminStmt = db.prepare<[string, string, string]>(
      "UPDATE users SET role = 'admin', password_hash = ? WHERE email = ? COLLATE NOCASE AND role != 'admin' OR (email = ? COLLATE NOCASE AND role = 'admin')",
    );
  }
  return { selectByIdStmt, selectByEmailStmt, insertUserStmt, promoteAdminStmt };
}

export function findUserById(id: string): InternalUserRecord | null {
  const { selectByIdStmt } = getStatements();
  const row = selectByIdStmt.get(id);
  return row ? mapRowToInternal(row) : null;
}

export function findUserByEmail(email: string): InternalUserRecord | null {
  const normalized = email.trim().toLowerCase();
  const { selectByEmailStmt } = getStatements();
  const row = selectByEmailStmt.get(normalized);
  return row ? mapRowToInternal(row) : null;
}

/**
 * Inserts a new user with a lowercase email and pre-hashed password.
 * Signup routes always pass `role = 'fan'`. Only the startup seeder passes `'admin'`.
 */
export function createUser(input: {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
}): InternalUserRecord {
  const { insertUserStmt } = getStatements();
  const id = crypto.randomUUID();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const createdAt = new Date().toISOString();

  insertUserStmt.run(id, email, input.passwordHash, name, input.role, createdAt);
  return {
    id,
    email,
    passwordHash: input.passwordHash,
    name,
    role: input.role,
    createdAt,
  };
}

/**
 * Ensures the seeded admin email has role `'admin'` and the configured password hash.
 */
export function ensureAdminRoleAndPassword(email: string, passwordHash: string): void {
  const normalized = email.trim().toLowerCase();
  const { promoteAdminStmt } = getStatements();
  promoteAdminStmt.run(passwordHash, normalized, normalized);
}
