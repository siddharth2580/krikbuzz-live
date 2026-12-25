import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config();

/** Strict regex so dynamically generated test schema names are always safe SQL identifiers. */
const VALID_SCHEMA_NAME = /^[a-z0-9_]+$/;

function resolveConnectionConfig(rawUrl: string): {
  connectionString: string;
  ssl: false | { rejectUnauthorized: false };
} {
  try {
    const parsed = new URL(rawUrl);
    const sslMode = (parsed.searchParams.get('sslmode') ?? '').toLowerCase();
    if (sslMode === 'disable') {
      return { connectionString: rawUrl, ssl: false };
    }
    const isLocalHost =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    if (isLocalHost && sslMode !== 'require' && sslMode !== 'verify-full' && sslMode !== 'verify-ca') {
      return { connectionString: rawUrl, ssl: false };
    }
    parsed.searchParams.delete('sslmode');
    return {
      connectionString: parsed.toString(),
      ssl: { rejectUnauthorized: false },
    };
  } catch {
    return { connectionString: rawUrl, ssl: { rejectUnauthorized: false } };
  }
}

export interface TestSchemaHandle {
  schemaName: string;
  cleanup: () => Promise<void>;
}

/**
 * Isolates each test file in its own temporary PostgreSQL schema using `TEST_DATABASE_URL`
 * (or falling back to `DATABASE_URL`). Never logs the connection URL or credentials.
 */
export async function setupPgTestSchema(prefix: string): Promise<TestSchemaHandle> {
  const rawConnectionString = (
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (!rawConnectionString) {
    throw new Error(
      'TEST_DATABASE_URL (or DATABASE_URL) must be set to run PostgreSQL integration tests.',
    );
  }

  const safePrefix = prefix.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const schemaName = `test_${safePrefix}_${crypto.randomBytes(6).toString('hex')}`;
  if (!VALID_SCHEMA_NAME.test(schemaName)) {
    throw new Error('Generated test schema name failed validation.');
  }

  const { connectionString, ssl } = resolveConnectionConfig(rawConnectionString);

  const adminClient = new Client({
    connectionString,
    ssl,
  });

  await adminClient.connect();
  try {
    await adminClient.query(`CREATE SCHEMA "${schemaName}"`);
  } finally {
    await adminClient.end();
  }

  process.env.DATABASE_URL = rawConnectionString;
  process.env.PG_SCHEMA = schemaName;

  return {
    schemaName,
    cleanup: async () => {
      const cleanupClient = new Client({
        connectionString,
        ssl,
      });
      await cleanupClient.connect();
      try {
        await cleanupClient.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      } finally {
        await cleanupClient.end();
        delete process.env.PG_SCHEMA;
      }
    },
  };
}
