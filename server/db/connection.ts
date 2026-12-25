import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';

/**
 * Singleton PostgreSQL connection pool managed via `pg`.
 *
 * Design notes:
 * - Reads `DATABASE_URL` directly from `process.env` so startup fails fast if missing
 *   and tests can point at `TEST_DATABASE_URL` with an isolated schema.
 * - Never logs the connection URL, username, password, or host credentials.
 * - Uses `ssl: { rejectUnauthorized: false }` for Neon / hosted PostgreSQL by default,
 *   while honoring explicit `sslmode=disable` or unencrypted local loopback test URLs.
 */
let poolInstance: Pool | null = null;

/** Strict identifier check for optional `PG_SCHEMA` (used only for isolated test schemas). */
const VALID_SCHEMA_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Ensures `DATABASE_URL` is configured and non-empty.
 * Throws a clear startup error without ever echoing the secret value.
 */
export function assertDatabaseUrl(): string {
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (!url) {
    throw new Error(
      'DATABASE_URL environment variable is required to connect to PostgreSQL. Set DATABASE_URL in your environment or Settings > Secrets.',
    );
  }
  return url;
}

/**
 * Normalizes `connectionString` and `ssl` for `pg.Pool`.
 *
 * In `pg@8.23+` (`pg-connection-string`), leaving `?sslmode=require` in the URL causes
 * `pg` to parse it as `ssl: {}` and treat it as `verify-full`, overriding the explicit
 * `ssl: { rejectUnauthorized: false }` option passed to `new Pool(...)`.
 * Stripping `sslmode` when TLS is enabled (while respecting `sslmode=disable` and
 * unencrypted local loopback test URLs) ensures Neon connections reliably use
 * `{ rejectUnauthorized: false }` without handshake overrides or warnings.
 */
function resolveConnectionConfig(rawUrl: string): Pick<PoolConfig, 'connectionString' | 'ssl'> {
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
    // If URL parsing fails, let pg validate it and keep Neon-compatible SSL enabled.
    return { connectionString: rawUrl, ssl: { rejectUnauthorized: false } };
  }
}

/**
 * Returns the validated `PG_SCHEMA` identifier (used only for isolated test schemas),
 * or null in normal production/development operation.
 */
function resolveTestSchema(): string | null {
  const rawSchema = (process.env.PG_SCHEMA ?? '').trim();
  if (!rawSchema) return null;
  if (!VALID_SCHEMA_NAME.test(rawSchema)) {
    throw new Error('PG_SCHEMA contains invalid characters.');
  }
  return rawSchema;
}

/**
 * Returns true if the error is a PostgreSQL UNIQUE constraint violation (SQLSTATE 23505).
 */
export function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === '23505');
}

/**
 * Returns the shared `pg.Pool` instance, creating it lazily on first access.
 */
export function getPool(): Pool {
  if (poolInstance) {
    return poolInstance;
  }

  const rawConnectionString = assertDatabaseUrl();
  const { connectionString, ssl } = resolveConnectionConfig(rawConnectionString);
  // Validate PG_SCHEMA eagerly if provided.
  resolveTestSchema();

  const pool = new Pool({
    connectionString,
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  // Catch idle client errors so the server logs cleanly instead of crashing unhandled.
  // Log only the error message — never the connection string.
  pool.on('error', (err) => {
    console.error('[db] Unexpected idle PostgreSQL client error:', err.message);
  });

  poolInstance = pool;
  console.log('[db] PostgreSQL connection pool initialized.');
  return pool;
}

/**
 * Runs a single parameterized query (`$1, $2, ...`) against the shared pool.
 * When `PG_SCHEMA` is set (tests only), sets `search_path` on the checked-out client
 * instead of using a startup `options` parameter so Neon pooled URLs also work cleanly.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
): Promise<QueryResult<T>> {
  const pool = getPool();
  const testSchema = resolveTestSchema();
  if (!testSchema) {
    return pool.query<T>(text, params as unknown[]);
  }

  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${testSchema}", public`);
    return await client.query<T>(text, params as unknown[]);
  } finally {
    client.release();
  }
}

/**
 * Executes `fn` inside an explicit PostgreSQL transaction (`BEGIN` / `COMMIT` / `ROLLBACK`)
 * on a dedicated `PoolClient`, always releasing the client back to the pool in `finally`.
 */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const pool = getPool();
  const testSchema = resolveTestSchema();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (testSchema) {
      await client.query(`SET LOCAL search_path TO "${testSchema}", public`);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      const msg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      console.error('[db] Failed to roll back PostgreSQL transaction:', msg);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Drains and closes the PostgreSQL connection pool during graceful shutdown.
 */
export async function closeDb(): Promise<void> {
  if (!poolInstance) return;

  const poolToClose = poolInstance;
  poolInstance = null;
  try {
    await poolToClose.end();
    console.log('[db] PostgreSQL connection pool closed.');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[db] Error closing PostgreSQL connection pool:', message);
  }
}
