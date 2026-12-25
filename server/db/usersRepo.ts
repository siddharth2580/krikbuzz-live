import crypto from 'node:crypto';
import type { PublicUser, UserRole } from '../types.ts';
import { query } from './connection.ts';

/** Full internal row shape returned from PostgreSQL (includes password_hash). */
interface UserRow {
  id: string;
  email: string;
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
    email: row.email.trim().toLowerCase(),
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
 * Finds a user by primary key `id`. Returns null if not found.
 */
export async function findUserById(id: string): Promise<InternalUserRecord | null> {
  const result = await query<UserRow>(
    `SELECT id, email, password_hash, name, role, created_at
     FROM users
     WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  return row ? mapRowToInternal(row) : null;
}

/**
 * Finds a user by email (trimmed and lowercased to match auth normalization rules).
 */
export async function findUserByEmail(email: string): Promise<InternalUserRecord | null> {
  const normalized = email.trim().toLowerCase();
  const result = await query<UserRow>(
    `SELECT id, email, password_hash, name, role, created_at
     FROM users
     WHERE LOWER(TRIM(email)) = $1`,
    [normalized],
  );
  const row = result.rows[0];
  return row ? mapRowToInternal(row) : null;
}

/**
 * Inserts a new user with a lowercase email and pre-hashed password.
 * Signup routes always pass `role = 'fan'`. Only the startup seeder passes `'admin'`.
 */
export async function createUser(input: {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
}): Promise<InternalUserRecord> {
  const id = crypto.randomUUID();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const createdAt = new Date().toISOString();

  await query(
    `INSERT INTO users (id, email, password_hash, name, role, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, email, input.passwordHash, name, input.role, createdAt],
  );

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
 * Ensures the seeded admin email is normalized, has role `'admin'`, and uses the current password hash.
 */
export async function ensureAdminRoleAndPassword(
  email: string,
  passwordHash: string,
): Promise<void> {
  const normalized = email.trim().toLowerCase();
  await query(
    `UPDATE users
     SET email = $1, role = 'admin', password_hash = $2
     WHERE LOWER(TRIM(email)) = $3`,
    [normalized, passwordHash, normalized],
  );
}
