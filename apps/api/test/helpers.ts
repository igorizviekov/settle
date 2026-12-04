import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { createPool, type Db } from '../src/db.js';
import { loadSeed } from '../src/seed.js';

/**
 * Per-file test context: one app + pool for the file, and a freshly seeded database before every test,
 * so tests never depend on each other's data.
 */
export function useTestContext() {
  const ctx = {} as { pool: Db; app: FastifyInstance };
  beforeAll(async () => {
    ctx.pool = testPool();
    ctx.app = buildApp(ctx.pool, { logger: false });
    await ctx.app.ready();
  });
  afterAll(async () => {
    await ctx.app.close();
    await ctx.pool.end();
  });
  beforeEach(async () => {
    await resetDb(ctx.pool);
  });
  return ctx;
}

type Items = Array<{ productId: string; quantity: number }>;

/** The email each test session signed in with, so placing an order can send it like the checkout does. */
const sessionEmails = new Map<string, string>();
export const sessionEmail = (cookie: string) => sessionEmails.get(cookie);

/** Thin wrappers over the HTTP API, so tests read like the flows they exercise. */
export function apiClient(app: FastifyInstance) {
  const post = (cookie: string, url: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, headers: { cookie, ...headers }, payload: payload as object });
  return {
    quote: (cookie: string, items: Items, couponCode?: string) =>
      post(cookie, '/api/orders/quote', { items, couponCode }),
    placeOrder: (cookie: string, items: Items, opts: { couponCode?: string; key?: string; email?: string } = {}) =>
      post(
        cookie,
        '/api/orders',
        { email: opts.email ?? sessionEmails.get(cookie), items, couponCode: opts.couponCode },
        opts.key ? { 'idempotency-key': opts.key } : {},
      ),
    pay: (cookie: string, orderId: string, outcome: 'success' | 'failure' = 'success') =>
      post(cookie, `/api/orders/${orderId}/payments`, {
        outcome,
        bank: 'Barclays',
        ...(outcome === 'failure' ? { failureReason: 'insufficient_funds' } : {}),
      }),
    refund: (cookie: string, orderId: string) =>
      post(cookie, `/api/orders/${orderId}/refund`, { reason: 'changed_mind' }),
    order: (cookie: string, orderId: string) =>
      app.inject({ method: 'GET', url: `/api/orders/${orderId}`, headers: { cookie } }),
    orders: (cookie: string, query = '') =>
      app.inject({ method: 'GET', url: `/api/orders${query}`, headers: { cookie } }),
    session: (cookie: string) => app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } }),
  };
}

export async function customerCounts(pool: Db, email: string) {
  const { rows } = await pool.query<{ completed: number; abandoned: number }>(
    `SELECT completed_orders_count AS completed, abandoned_orders_count AS abandoned FROM customers WHERE email = $1`,
    [email],
  );
  return rows[0]!;
}

/** Polls until the check passes, for asserting on background work. */
export async function waitFor<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor: condition not met in time');
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const SEED_DIR = fileURLToPath(new URL('../../../seed/', import.meta.url));

export function testPool(): Db {
  return createPool(process.env.TEST_DATABASE_URL);
}

/** Truncates every table and reloads the realistic seed data set. */
export async function resetDb(pool: Db): Promise<void> {
  await pool.query(
    `TRUNCATE customers, coupons, products, orders, order_lines, payments, jobs, sim_refund_ledger RESTART IDENTITY CASCADE`,
  );
  await loadSeed(pool, SEED_DIR, () => undefined);
}

export async function signIn(app: FastifyInstance, email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/session', payload: { email } });
  if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === 'settle_session');
  if (!cookie) throw new Error('no session cookie');
  const header = `${cookie.name}=${cookie.value}`;
  sessionEmails.set(header, email);
  return header;
}

export async function productId(pool: Db, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM products WHERE name = $1`, [name]);
  if (!rows[0]) throw new Error(`no product ${name}`);
  return rows[0].id;
}

export async function stockOf(pool: Db, id: string): Promise<number> {
  const { rows } = await pool.query<{ in_stock: number }>(`SELECT in_stock FROM products WHERE id = $1`, [id]);
  return rows[0]!.in_stock;
}

/**
 * Ends an order's payment window right now, as if 10 minutes had elapsed. clock_timestamp() keeps
 * the deadline after anything that already happened (creation, payment attempts), like real time would.
 */
export async function makeOverdue(pool: Db, orderId: string): Promise<void> {
  await pool.query(`UPDATE orders SET expires_at = clock_timestamp() WHERE id = $1`, [orderId]);
}
