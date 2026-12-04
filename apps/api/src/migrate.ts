/**
 * One-off release job: applies SQL migrations, then seeds an empty database.
 * Runs before any API or worker replica starts, so replicas never race to migrate.
 *
 *   node dist/migrate.js           migrate + seed if empty
 *   node dist/migrate.js --reset   drop everything first (local demos only)
 */
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { createPool } from './db.js';
import { applyMigrations } from './migrations.js';
import { loadSeed } from './seed.js';

const SEED_DIR = config.SEED_DIR ?? fileURLToPath(new URL('../../../seed/', import.meta.url));
const LOCK_ID = 727_001; // advisory lock: only one migrator at a time

const pool = createPool(config.DATABASE_URL, 0); // migrations and seeding may run longer than a request
const client = await pool.connect();
try {
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);

  if (process.argv.includes('--reset')) {
    if (config.NODE_ENV === 'production' && !process.env.ALLOW_RESET) {
      throw new Error('Refusing to reset a production database (set ALLOW_RESET=1 to override)');
    }
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    console.log('Database reset.');
  }

  await applyMigrations(client);

  const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM customers');
  if (rows[0]!.n === 0) {
    await loadSeed(pool, SEED_DIR);
  } else {
    console.log('Database already has data; skipping seed.');
  }
} finally {
  await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
  client.release();
  await pool.end();
}
