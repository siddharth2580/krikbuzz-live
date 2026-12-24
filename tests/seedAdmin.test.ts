import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Isolated tests for startup admin seeding:
 * - skipped when ADMIN_EMAIL or ADMIN_PASSWORD is missing
 * - creates admin with trimmed, lowercase email when missing
 * - updates password hash and promotes role to 'admin' when user already exists
 * - never logs the password or hash
 */
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-seed-admin-'));
const tempDbPath = path.join(tempDir, 'test.db');

process.env.DATABASE_PATH = tempDbPath;
process.env.JWT_SECRET = 'test-seed-admin-jwt-secret-at-least-32-bytes';

let seedAdminUser: typeof import('../server/db/seedAdmin.ts')['seedAdminUser'];
let findUserByEmail: typeof import('../server/db/usersRepo.ts')['findUserByEmail'];
let closeDb: typeof import('../server/db/connection.ts')['closeDb'];
let getDb: typeof import('../server/db/connection.ts')['getDb'];

beforeAll(async () => {
  const { runMigrations } = await import('../server/db/migrations.ts');
  ({ closeDb, getDb } = await import('../server/db/connection.ts'));
  ({ seedAdminUser } = await import('../server/db/seedAdmin.ts'));
  ({ findUserByEmail } = await import('../server/db/usersRepo.ts'));

  runMigrations();
});

afterAll(() => {
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;
  closeDb?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('seedAdminUser', () => {
  it('skips and logs one line when env vars are missing', () => {
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = seedAdminUser();

    expect(result).toBe('skipped');
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toMatch(/skipped/i);
    logSpy.mockRestore();
  });

  it('creates admin with trimmed lowercase email and never logs password or hash', () => {
    const secretPassword = 'InitialAdminPassword!42';
    process.env.ADMIN_EMAIL = '  Admin.User@Example.COM  ';
    process.env.ADMIN_PASSWORD = secretPassword;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = seedAdminUser();

    expect(result).toBe('created');
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = String(logSpy.mock.calls[0][0]);
    expect(logged).toMatch(/created/i);
    expect(logged).not.toContain(secretPassword);
    expect(logged).not.toContain('$2a$');
    expect(logged).not.toContain('$2b$');
    logSpy.mockRestore();

    const user = findUserByEmail('  ADMIN.USER@example.com ');
    expect(user).not.toBeNull();
    expect(user!.email).toBe('admin.user@example.com');
    expect(user!.role).toBe('admin');
    expect(bcrypt.compareSync(secretPassword, user!.passwordHash)).toBe(true);
  });

  it('updates existing user password hash and sets role to admin when email matches trimmed/lowercase', () => {
    const oldPassword = 'OldFanPassword!11';
    const newPassword = 'RotatedAdminPassword!99';

    // Simulate a legacy row stored as role='fan' with whitespace and uppercase letters.
    getDb()
      .prepare(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES (?, ?, ?, ?, 'fan', ?)`,
      )
      .run(
        'existing-user-id',
        '  Boss@Example.COM ',
        bcrypt.hashSync(oldPassword, 10),
        'Boss',
        new Date().toISOString(),
      );

    process.env.ADMIN_EMAIL = 'boss@example.com';
    process.env.ADMIN_PASSWORD = newPassword;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = seedAdminUser();

    expect(result).toBe('updated');
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = String(logSpy.mock.calls[0][0]);
    expect(logged).toMatch(/updated/i);
    expect(logged).not.toContain(newPassword);
    expect(logged).not.toContain(oldPassword);
    expect(logged).not.toContain('$2a$');
    expect(logged).not.toContain('$2b$');
    logSpy.mockRestore();

    const updated = findUserByEmail('  BOSS@EXAMPLE.COM  ');
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe('existing-user-id');
    expect(updated!.email).toBe('boss@example.com');
    expect(updated!.role).toBe('admin');
    expect(bcrypt.compareSync(oldPassword, updated!.passwordHash)).toBe(false);
    expect(bcrypt.compareSync(newPassword, updated!.passwordHash)).toBe(true);
  });
});
