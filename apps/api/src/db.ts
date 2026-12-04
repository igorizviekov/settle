import pg from 'pg';
import { config } from './config.js';

// Return bigint columns (order numbers, ids) as JS numbers; they stay far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number.parseInt(v, 10));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
/** Anything that can run a query: the pool or a client inside a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

/**
 * Every query, lock waits included, is cut off after DB_STATEMENT_TIMEOUT_MS, so a stuck query can't hold
 * a connection or outlast a shutdown drain. Pass 0 to disable (migrations).
 */
export function createPool(
  connectionString = config.DATABASE_URL,
  statementTimeoutMs = config.DB_STATEMENT_TIMEOUT_MS,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: config.DB_POOL_SIZE,
    idleTimeoutMillis: 30_000,
    ...(statementTimeoutMs > 0 ? { statement_timeout: statementTimeoutMs } : {}),
  });
  // An idle client losing its connection (e.g. Postgres restart) must not crash the process.
  pool.on('error', (err) => console.error('[db] idle client error', err.message));
  return pool;
}

/** Runs fn in a transaction; commits on success, rolls back on any error. */
export async function withTx<T>(pool: pg.Pool, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Postgres error code for unique_violation, with the violated constraint/index name. */
export function uniqueViolation(err: unknown): string | null {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' ? (e.constraint ?? '') : null;
}
