import pg from 'pg';
import { applyMigrations } from '../src/migrations.js';

/** Recreates the test database once per run and applies migrations. */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://settle:settle@localhost:5432/settle_test');
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error(`Integration tests need Postgres at ${url.host}. Start it with: docker compose up -d postgres`, {
      cause: err,
    });
  }
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await applyMigrations(client, undefined, () => undefined);
  await client.end();
}
