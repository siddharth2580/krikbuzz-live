import bcrypt from 'bcryptjs';
import { config } from '../config.ts';
import { createUser, ensureAdminRoleAndPassword, findUserByEmail } from './usersRepo.ts';

/**
 * Idempotently seeds one admin account on server startup using ADMIN_EMAIL and
 * ADMIN_PASSWORD from environment variables. Never logs the password or hash.
 *
 * - If either env var is missing: skips and logs one line.
 * - If no user exists with the normalized (trimmed, lowercase) email: creates it with role `'admin'`.
 * - If a user already exists: updates its password hash from the current ADMIN_PASSWORD and sets role to `'admin'`.
 */
export async function seedAdminUser(): Promise<'created' | 'updated' | 'skipped'> {
  const adminEmail = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD ?? '';

  if (!adminEmail || !adminPassword) {
    console.log('[auth] Admin seeding skipped (ADMIN_EMAIL or ADMIN_PASSWORD not set).');
    return 'skipped';
  }

  const existing = await findUserByEmail(adminEmail);
  const passwordHash = await bcrypt.hash(adminPassword, config.bcryptSaltRounds);

  if (!existing) {
    await createUser({
      email: adminEmail,
      passwordHash,
      name: 'Admin',
      role: 'admin',
    });
    console.log(`[auth] Admin created for ${adminEmail}.`);
    return 'created';
  }

  await ensureAdminRoleAndPassword(adminEmail, passwordHash);
  console.log(`[auth] Admin updated for ${adminEmail}.`);
  return 'updated';
}
