import bcrypt from 'bcryptjs';
import { config } from '../config.ts';
import { createUser, ensureAdminRoleAndPassword, findUserByEmail } from './usersRepo.ts';

/**
 * Idempotently seeds one admin account on server startup using ADMIN_EMAIL and
 * ADMIN_PASSWORD from environment variables. Never logs the plaintext password.
 *
 * If either env var is missing, seeding is skipped gracefully so dev environments
 * still boot without crashing.
 */
export function seedAdminUser(): void {
  const { adminEmail, adminPassword, bcryptSaltRounds } = config;

  if (!adminEmail || !adminPassword) {
    console.log(
      '[auth] Admin seeding skipped (set ADMIN_EMAIL and ADMIN_PASSWORD in .env to enable).',
    );
    return;
  }

  if (adminPassword.length < 8) {
    console.warn('[auth] Admin seeding skipped: ADMIN_PASSWORD must be at least 8 characters.');
    return;
  }

  const existing = findUserByEmail(adminEmail);
  const passwordHash = bcrypt.hashSync(adminPassword, bcryptSaltRounds);

  if (!existing) {
    createUser({
      email: adminEmail,
      passwordHash,
      name: 'Admin',
      role: 'admin',
    });
    console.log(`[auth] Seeded admin account for ${adminEmail}.`);
    return;
  }

  // Only rewrite password/role when needed so restarts stay fast.
  const passwordMatches = existing.passwordHash
    ? bcrypt.compareSync(adminPassword, existing.passwordHash)
    : false;
  if (existing.role !== 'admin' || !passwordMatches) {
    ensureAdminRoleAndPassword(adminEmail, passwordHash);
    console.log(`[auth] Updated seeded admin credentials/role for ${adminEmail}.`);
  }
}
