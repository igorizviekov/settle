import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type Lifecycle } from '../src/app.js';
import type { Db } from '../src/db.js';
import { sweepExpiredOrders } from '../src/domain/expiry.js';
import { jobKeys } from '../src/domain/orders.js';
import { createHandlers } from '../src/jobs/handlers.js';
import { claimJobs, completeJob, enqueue, failJob, requeueDeadJob, type Job } from '../src/jobs/queue.js';
import type { Email } from '../src/notifications/mailer.js';
import { createSimulatedRefundGateway } from '../src/payments/refund-gateway.js';
import { makeOverdue, productId, resetDb, sessionEmail, signIn, stockOf, testPool } from './helpers.js';

let pool: Db;
let app: FastifyInstance;
const sent: Email[] = [];

const OLIVER = 'oliver.bennett@example.com'; // GB/GBP: HOMEOFFICE15 (electronics), THANKYOU5 (all)
const AOIFE = 'aoife.byrne@example.com'; // IE/EUR

beforeAll(async () => {
  pool = testPool();
  app = buildApp(pool, { logger: false });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
beforeEach(async () => {
  sent.length = 0;
  await resetDb(pool);
});

const handlers = () =>
  createHandlers({
    pool,
    mailer: { send: async (e) => void sent.push(e) },
    refunds: createSimulatedRefundGateway(pool),
  });

async function placeOrder(
  cookie: string,
  items: Array<{ productId: string; quantity: number }>,
  extra: { couponCode?: string; key?: string; email?: string } = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/orders',
    headers: { cookie, ...(extra.key ? { 'idempotency-key': extra.key } : {}) },
    payload: { email: extra.email ?? sessionEmail(cookie), items, couponCode: extra.couponCode },
  });
}

async function pay(cookie: string, orderId: string, outcome: 'success' | 'failure' = 'success') {
  return app.inject({
    method: 'POST',
    url: `/api/orders/${orderId}/payments`,
    headers: { cookie },
    payload: { outcome, bank: 'Barclays', ...(outcome === 'failure' ? { failureReason: 'insufficient_funds' } : {}) },
  });
}

describe('identity and scoping', () => {
  it('rejects unknown emails and hides other customers’ orders', async () => {
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/auth/session',
      payload: { email: 'nobody@example.com' },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('CUSTOMER_NOT_FOUND');

    const anonymous = await app.inject({ method: 'GET', url: '/api/orders' });
    expect(anonymous.statusCode).toBe(401);

    // Being signed out is a normal state, not an error.
    const session = await app.inject({ method: 'GET', url: '/api/auth/session' });
    expect(session.statusCode).toBe(200);
    expect(session.json()).toEqual({ customer: null });

    const { rows } = await pool.query<{ id: string }>(
      `SELECT o.id FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.email = $1 LIMIT 1`,
      [AOIFE],
    );
    const oliver = await signIn(app, OLIVER);
    const res = await app.inject({ method: 'GET', url: `/api/orders/${rows[0]!.id}`, headers: { cookie: oliver } });
    expect(res.statusCode).toBe(404);
  });

  it('matches emails case-insensitively', async () => {
    await expect(signIn(app, '  Oliver.Bennett@EXAMPLE.com ')).resolves.toContain('settle_session=');
  });
});

describe('quote', () => {
  it('prices in the customer’s market and applies a category coupon to matching lines only', async () => {
    const cookie = await signIn(app, OLIVER);
    const monitor = await productId(pool, 'Lumen 27" 4K USB-C Monitor');
    const throwId = await productId(pool, 'Wool Bouclé Throw, Ivory');
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders/quote',
      headers: { cookie },
      payload: {
        items: [
          { productId: monitor, quantity: 1 },
          { productId: throwId, quantity: 2 },
        ],
        couponCode: 'homeoffice15',
      },
    });
    expect(res.statusCode).toBe(200);
    const q = res.json();
    expect(q.currency).toBe('GBP');
    expect(q.vatRateBps).toBe(2000);
    expect(q.lines[0].discountMinor).toBeGreaterThan(0);
    expect(q.lines[1].discountMinor).toBe(0);
    // Quotes never reserve stock.
    expect(await stockOf(pool, monitor)).toBe(18);
  });

  it('explains why a coupon can’t be used', async () => {
    const cookie = await signIn(app, OLIVER);
    const throwId = await productId(pool, 'Wool Bouclé Throw, Ivory');
    const quote = (couponCode: string) =>
      app.inject({
        method: 'POST',
        url: '/api/orders/quote',
        headers: { cookie },
        payload: { items: [{ productId: throwId, quantity: 1 }], couponCode },
      });
    expect((await quote('HOMEOFFICE15')).json().code).toBe('COUPON_NOT_APPLICABLE');
    expect((await quote('WELCOME10')).json().code).toBe('COUPON_IN_USE'); // used on a refunded order in the history
    expect((await quote('NOPE')).json().code).toBe('COUPON_INVALID');
  });

  it('refuses products not sold in the customer’s currency', async () => {
    const cookie = await signIn(app, AOIFE);
    const freeview = await productId(pool, 'Vista Freeview Play 4K Recorder, 1TB');
    const res = await app.inject({
      method: 'POST',
      url: '/api/orders/quote',
      headers: { cookie },
      payload: { items: [{ productId: freeview, quantity: 1 }] },
    });
    expect(res.json().code).toBe('PRODUCT_UNAVAILABLE_IN_CURRENCY');
  });
});

describe('order creation', () => {
  it('sells the last unit exactly once under concurrency', async () => {
    const earbuds = await productId(pool, 'Aria Buds Pro Wireless Earbuds');
    const customers = [
      OLIVER,
      'amelia.clarke@example.com',
      'priya.shah@example.net',
      'grace.mitchell@example.com',
      'hannah.price@example.com',
    ];
    const cookies = await Promise.all(customers.map((e) => signIn(app, e)));
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        placeOrder(cookies[i % cookies.length]!, [{ productId: earbuds, quantity: 1 }], { key: `race-attempt-${i}` }),
      ),
    );
    const created = results.filter((r) => r.statusCode === 201);
    expect(created).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409).every((r) => r.json().code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await stockOf(pool, earbuds)).toBe(0);
  });

  it('is idempotent: retrying with the same key returns the same order', async () => {
    const cookie = await signIn(app, OLIVER);
    const mouse = await productId(pool, 'Glide Wireless Ergonomic Mouse');
    const first = await placeOrder(cookie, [{ productId: mouse, quantity: 2 }], { key: 'checkout-abc-123' });
    const second = await placeOrder(cookie, [{ productId: mouse, quantity: 2 }], { key: 'checkout-abc-123' });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.json().id).toBe(first.json().id);
    expect(await stockOf(pool, mouse)).toBe(62);
  });

  it('binds a key to its request: reordered lines replay, a different basket or coupon is rejected', async () => {
    const cookie = await signIn(app, OLIVER);
    const mouse = await productId(pool, 'Glide Wireless Ergonomic Mouse');
    const lamp = await productId(pool, 'Halo Smart LED Desk Lamp');
    const basket = [
      { productId: mouse, quantity: 1 },
      { productId: lamp, quantity: 1 },
    ];
    const key = 'checkout-def-456';
    const first = await placeOrder(cookie, basket, { key });
    const reordered = await placeOrder(cookie, [...basket].reverse(), { key });
    expect(first.statusCode).toBe(201);
    expect(reordered.statusCode).toBe(200);
    expect(reordered.json().id).toBe(first.json().id);

    const changed = await placeOrder(cookie, [{ productId: mouse, quantity: 2 }], { key });
    const withCoupon = await placeOrder(cookie, basket, { key, couponCode: 'THANKYOU5' });
    for (const res of [changed, withCoupon]) {
      expect(res.statusCode).toBe(422);
      expect(res.json().code).toBe('IDEMPOTENCY_KEY_REUSED');
    }
    expect((await pool.query(`SELECT 1 FROM orders WHERE idempotency_key = $1`, [key])).rowCount).toBe(1);
    expect(await stockOf(pool, mouse)).toBe(63);
  });

  it('takes the customer’s email, which must match the signed-in account', async () => {
    const cookie = await signIn(app, OLIVER);
    const mouse = await productId(pool, 'Glide Wireless Ergonomic Mouse');
    const items = [{ productId: mouse, quantity: 1 }];

    const someoneElse = await placeOrder(cookie, items, { email: AOIFE });
    expect(someoneElse.statusCode).toBe(422);
    expect(someoneElse.json().code).toBe('EMAIL_MISMATCH');
    expect((await placeOrder(cookie, items, { email: '' })).statusCode).toBe(400);
    expect(await stockOf(pool, mouse)).toBe(64);

    const sameEmail = await placeOrder(cookie, items, { email: ' Oliver.Bennett@EXAMPLE.com ' });
    expect(sameEmail.statusCode).toBe(201);
  });

  it('allows backorders when the product permits it', async () => {
    const cookie = await signIn(app, OLIVER);
    const sofa = await productId(pool, 'Hale Modular Corner Sofa, Charcoal');
    const res = await placeOrder(cookie, [{ productId: sofa, quantity: 2 }]);
    expect(res.statusCode).toBe(201);
    expect(await stockOf(pool, sofa)).toBe(-2);
  });

  it('reserves a single-use coupon, and frees it when the order expires', async () => {
    const cookie = await signIn(app, OLIVER);
    const notebook = await productId(pool, 'A5 Dotted Notebook, Recycled Paper');
    const first = await placeOrder(cookie, [{ productId: notebook, quantity: 1 }], { couponCode: 'THANKYOU5' });
    expect(first.statusCode).toBe(201);
    const second = await placeOrder(cookie, [{ productId: notebook, quantity: 1 }], { couponCode: 'THANKYOU5' });
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('COUPON_IN_USE');

    await makeOverdue(pool, first.json().id);
    const third = await placeOrder(cookie, [{ productId: notebook, quantity: 1 }], { couponCode: 'THANKYOU5' });
    expect(third.statusCode).toBe(201);
  });
});

describe('payment and expiry', () => {
  it('confirms a paid order, counts it and queues the confirmation email in the same transaction', async () => {
    const cookie = await signIn(app, OLIVER);
    const before = (await pool.query(`SELECT completed_orders_count FROM customers WHERE email = $1`, [OLIVER]))
      .rows[0];
    const order = (
      await placeOrder(cookie, [{ productId: await productId(pool, 'Halo Smart LED Desk Lamp'), quantity: 1 }])
    ).json();

    const declined = await pay(cookie, order.id, 'failure');
    expect(declined.json().paymentStatus).toBe('failed');
    expect(declined.json().availableActions).toContain('pay');

    const paid = await pay(cookie, order.id, 'success');
    expect(paid.statusCode).toBe(200);
    expect(paid.json().paymentStatus).toBe('paid');
    expect(paid.json().status).toBe('confirmed');
    expect(paid.json().availableActions).toEqual(['refund']);
    const after = (await pool.query(`SELECT completed_orders_count FROM customers WHERE email = $1`, [OLIVER])).rows[0];
    expect(after.completed_orders_count).toBe(before.completed_orders_count + 1);
    const job = await pool.query(`SELECT status FROM jobs WHERE dedupe_key = $1`, [jobKeys.confirmation(order.id)]);
    expect(job.rows[0]?.status).toBe('queued');

    expect((await pay(cookie, order.id)).json().code).toBe('INVALID_TRANSITION'); // can't pay twice
  });

  it('reads an overdue order as expired before the sweeper runs, rejects payment, then releases stock', async () => {
    const cookie = await signIn(app, OLIVER);
    const bedside = await productId(pool, 'Pella Walnut Bedside Table');
    const order = (await placeOrder(cookie, [{ productId: bedside, quantity: 2 }])).json();
    expect(await stockOf(pool, bedside)).toBe(0);
    const abandonedBefore = (
      await pool.query(`SELECT abandoned_orders_count AS n FROM customers WHERE email = $1`, [OLIVER])
    ).rows[0].n;

    await makeOverdue(pool, order.id);
    const detail = (await app.inject({ method: 'GET', url: `/api/orders/${order.id}`, headers: { cookie } })).json();
    expect(detail.paymentStatus).toBe('expired');
    expect(detail.availableActions).not.toContain('pay');

    const late = await pay(cookie, order.id);
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe('ORDER_EXPIRED');

    expect(await sweepExpiredOrders(pool)).toEqual([order.id]);
    expect(await stockOf(pool, bedside)).toBe(2);
    const abandonedAfter = (
      await pool.query(`SELECT abandoned_orders_count AS n FROM customers WHERE email = $1`, [OLIVER])
    ).rows[0].n;
    expect(abandonedAfter).toBe(abandonedBefore + 1);
    expect(await sweepExpiredOrders(pool)).toEqual([]); // idempotent
  });
});

describe('refunds and background jobs', () => {
  it('refunds exactly once even if the refund job runs twice', async () => {
    const cookie = await signIn(app, OLIVER);
    const order = (
      await placeOrder(cookie, [{ productId: await productId(pool, 'Volt 65W GaN USB-C Charger'), quantity: 1 }])
    ).json();
    await pay(cookie, order.id);

    const requested = await app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/refund`,
      headers: { cookie },
      payload: { reason: 'changed_mind' },
    });
    expect(requested.statusCode).toBe(202);
    expect(requested.json().paymentStatus).toBe('refund_pending');

    // Simulate a crash after the provider paid out: the job runs again.
    const job = { payload: { orderId: order.id } } as unknown as Job;
    const signal = new AbortController().signal;
    await handlers().process_refund(job, signal);
    await pool.query(`UPDATE orders SET payment_status = 'refund_pending' WHERE id = $1`, [order.id]);
    await handlers().process_refund(job, signal);

    const ledger = await pool.query(`SELECT count(*)::int AS n FROM sim_refund_ledger WHERE order_id = $1`, [order.id]);
    expect(ledger.rows[0].n).toBe(1);
    const final = (await app.inject({ method: 'GET', url: `/api/orders/${order.id}`, headers: { cookie } })).json();
    expect(final.paymentStatus).toBe('refunded');
    const emails = await pool.query(`SELECT count(*)::int AS n FROM jobs WHERE dedupe_key = $1`, [
      jobKeys.refundEmail(order.id),
    ]);
    expect(emails.rows[0].n).toBe(1);
  });

  it('retries failed jobs with backoff, dead-letters them, and can requeue', async () => {
    await enqueue(pool, {
      type: 'send_order_confirmation',
      payload: { orderId: 'x' },
      dedupeKey: 'test:dead',
      maxAttempts: 2,
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
      await new Promise((r) => setTimeout(r, 20)); // backoff base is 1 ms in tests
      const [job] = (await claimJobs(pool, 'w1', 10, 60_000)).filter((j) => j.dedupe_key === 'test:dead');
      expect(job?.attempts).toBe(attempt);
      expect(await failJob(pool, job!, 'w1', new Error('SMTP down'))).toBe(attempt === 2 ? 'dead' : 'retry');
    }
    expect((await pool.query(`SELECT status, last_error FROM jobs WHERE dedupe_key = 'test:dead'`)).rows[0]).toEqual({
      status: 'dead',
      last_error: 'SMTP down',
    });
    expect(await requeueDeadJob(pool, 'test:dead')).toBe(true);
  });

  it('reclaims a job whose worker died, and ignores the stale worker afterwards', async () => {
    await enqueue(pool, { type: 'send_order_confirmation', payload: { orderId: 'y' }, dedupeKey: 'test:lease' });
    const [crashed] = (await claimJobs(pool, 'worker-a', 10, 1)).filter((j) => j.dedupe_key === 'test:lease');
    expect(crashed).toBeDefined();
    await new Promise((r) => setTimeout(r, 20)); // lease (1 ms) runs out
    const [reclaimed] = (await claimJobs(pool, 'worker-b', 10, 60_000)).filter((j) => j.dedupe_key === 'test:lease');
    expect(reclaimed?.locked_by).toBe('worker-b');
    expect(reclaimed?.attempts).toBe(2);

    await completeJob(pool, crashed!, 'worker-a'); // stale owner: no effect
    expect((await pool.query(`SELECT status FROM jobs WHERE dedupe_key = 'test:lease'`)).rows[0].status).toBe(
      'running',
    );
    await completeJob(pool, reclaimed!, 'worker-b');
    expect((await pool.query(`SELECT status FROM jobs WHERE dedupe_key = 'test:lease'`)).rows[0].status).toBe('done');
  });

  it('fences results by claim, so a stale run on the same worker can’t record over the current one', async () => {
    await enqueue(pool, { type: 'send_order_confirmation', payload: { orderId: 'z' }, dedupeKey: 'test:fence' });
    const [stale] = (await claimJobs(pool, 'worker-a', 10, 1)).filter((j) => j.dedupe_key === 'test:fence');
    await new Promise((r) => setTimeout(r, 20)); // lease (1 ms) runs out while the first run is still going
    const [current] = (await claimJobs(pool, 'worker-a', 10, 60_000)).filter((j) => j.dedupe_key === 'test:fence');
    expect(current?.attempts).toBe(2);

    expect(await completeJob(pool, stale!, 'worker-a')).toBe(false);
    expect(await failJob(pool, stale!, 'worker-a', new Error('late failure'))).toBe('stale');
    const status = async () =>
      (await pool.query(`SELECT status FROM jobs WHERE dedupe_key = 'test:fence'`)).rows[0].status;
    expect(await status()).toBe('running');
    expect(await completeJob(pool, current!, 'worker-a')).toBe(true);
    expect(await status()).toBe('done');
  });

  it('sends the confirmation email with the order details', async () => {
    const cookie = await signIn(app, AOIFE);
    const order = (
      await placeOrder(cookie, [{ productId: await productId(pool, 'Jute Rug, Natural, 160×230cm'), quantity: 1 }], {
        couponCode: 'LOYALTY12',
      })
    ).json();
    await pay(cookie, order.id);
    await handlers().send_order_confirmation(
      { payload: { orderId: order.id } } as unknown as Job,
      new AbortController().signal,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(AOIFE);
    expect(sent[0]!.subject).toBe(`Order #${order.number} confirmed`);
    expect(sent[0]!.html).toContain('Jute Rug');
    expect(sent[0]!.html).toContain('LOYALTY12');
    expect(sent[0]!.html).toContain('VAT 23%');
  });
});

describe('operations', () => {
  it('fails readiness while draining but stays live, so the load balancer stops routing first', async () => {
    const lifecycle: Lifecycle = { draining: false };
    const api = buildApp(pool, { logger: false }, lifecycle);
    await api.ready();
    expect((await api.inject('/api/health/ready')).statusCode).toBe(200);
    lifecycle.draining = true;
    const ready = await api.inject('/api/health/ready');
    expect(ready.statusCode).toBe(503);
    expect(ready.json().status).toBe('draining');
    expect((await api.inject('/api/health/live')).statusCode).toBe(200);
    await api.close();
  });

  it('cuts off a query that outlives the statement timeout', async () => {
    await expect(pool.query('SELECT pg_sleep(5)')).rejects.toThrow(/statement timeout/);
  });
});
