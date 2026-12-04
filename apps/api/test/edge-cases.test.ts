// Edge cases and concurrency against a real Postgres, through the HTTP API.
import { describe, expect, it } from 'vitest';
import { jobKeys } from '../src/domain/orders.js';
import { sweepExpiredOrders } from '../src/domain/expiry.js';
import { apiClient, customerCounts, makeOverdue, productId, signIn, stockOf, useTestContext } from './helpers.js';

const ctx = useTestContext();
const api = () => apiClient(ctx.app);

const OLIVER = 'oliver.bennett@example.com';
const LUKAS = 'lukas.weber@example.net'; // UK delivery, billed in EUR
const HANNAH = 'hannah.price@example.com'; // 8 orders in the seed history

async function oliverOrder(name = 'A5 Dotted Notebook, Recycled Paper', extra: { couponCode?: string } = {}) {
  const cookie = await signIn(ctx.app, OLIVER);
  const res = await api().placeOrder(cookie, [{ productId: await productId(ctx.pool, name), quantity: 1 }], extra);
  expect(res.statusCode).toBe(201);
  return { cookie, order: res.json() as { id: string; number: number; totalMinor: number } };
}

describe('concurrent requests', () => {
  it('a double-clicked payment charges once and counts once', async () => {
    const { cookie, order } = await oliverOrder();
    const before = await customerCounts(ctx.pool, OLIVER);

    const results = await Promise.all([api().pay(cookie, order.id), api().pay(cookie, order.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    const { rows } = await ctx.pool.query(
      `SELECT count(*)::int AS n FROM payments WHERE order_id = $1 AND outcome = 'succeeded'`,
      [order.id],
    );
    expect(rows[0].n).toBe(1);
    expect((await customerCounts(ctx.pool, OLIVER)).completed).toBe(before.completed + 1);
    const jobs = await ctx.pool.query(`SELECT count(*)::int AS n FROM jobs WHERE dedupe_key = $1`, [
      jobKeys.confirmation(order.id),
    ]);
    expect(jobs.rows[0].n).toBe(1);
  });

  it('two refund requests at once produce one refund', async () => {
    const { cookie, order } = await oliverOrder();
    await api().pay(cookie, order.id);
    const results = await Promise.all([api().refund(cookie, order.id), api().refund(cookie, order.id)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([202, 409]);
    const jobs = await ctx.pool.query(`SELECT count(*)::int AS n FROM jobs WHERE dedupe_key = $1`, [
      jobKeys.refund(order.id),
    ]);
    expect(jobs.rows[0].n).toBe(1);
  });

  it('two requests with the same idempotency key create one order and reserve stock once', async () => {
    const cookie = await signIn(ctx.app, OLIVER);
    const lamp = await productId(ctx.pool, 'Halo Smart LED Desk Lamp');
    const items = [{ productId: lamp, quantity: 2 }];
    const [a, b] = await Promise.all([
      api().placeOrder(cookie, items, { key: 'same-checkout-key' }),
      api().placeOrder(cookie, items, { key: 'same-checkout-key' }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.json().id).toBe(b.json().id);
    expect(await stockOf(ctx.pool, lamp)).toBe(29);
  });
});

describe('order validation', () => {
  it('rejects sold-out, unknown and unpriced products with specific reasons', async () => {
    const cookie = await signIn(ctx.app, OLIVER);
    const soldOut = await api().quote(cookie, [
      { productId: await productId(ctx.pool, 'Fenwick 5-Shelf Bookcase, White'), quantity: 1 },
    ]);
    expect(soldOut.statusCode).toBe(409);
    expect(soldOut.json()).toMatchObject({ code: 'INSUFFICIENT_STOCK', available: 0 });

    const lowStock = await api().quote(cookie, [
      { productId: await productId(ctx.pool, 'Pella Walnut Bedside Table'), quantity: 3 },
    ]);
    expect(lowStock.json()).toMatchObject({ code: 'INSUFFICIENT_STOCK', available: 2 });

    const unknown = await api().quote(cookie, [{ productId: 'prd_doesnotexist', quantity: 1 }]);
    expect(unknown.json().code).toBe('PRODUCT_NOT_FOUND');

    const comingSoon = await api().quote(cookie, [
      { productId: await productId(ctx.pool, 'Linnea Desk Shelf Add-on'), quantity: 1 },
    ]);
    expect(comingSoon.json().code).toBe('PRODUCT_UNAVAILABLE_IN_CURRENCY');
  });

  it('rejects an expired coupon', async () => {
    await ctx.pool.query(`UPDATE coupons SET expired = true WHERE code = 'THANKYOU5'`);
    const cookie = await signIn(ctx.app, OLIVER);
    const res = await api().quote(
      cookie,
      [{ productId: await productId(ctx.pool, 'A5 Dotted Notebook, Recycled Paper'), quantity: 1 }],
      'THANKYOU5',
    );
    expect(res.json().code).toBe('COUPON_EXPIRED');
  });

  it('rejects an empty basket and silly quantities', async () => {
    const cookie = await signIn(ctx.app, OLIVER);
    const notebook = await productId(ctx.pool, 'A5 Dotted Notebook, Recycled Paper');
    expect((await api().quote(cookie, [])).statusCode).toBe(400);
    expect((await api().quote(cookie, [{ productId: notebook, quantity: 0 }])).statusCode).toBe(400);
    expect((await api().quote(cookie, [{ productId: notebook, quantity: 1.5 }])).statusCode).toBe(400);
    expect(
      (
        await api().quote(cookie, [
          { productId: notebook, quantity: 60 },
          { productId: notebook, quantity: 60 },
        ])
      ).statusCode,
    ).toBe(400);
  });

  it('prices a mixed customer in their currency with their delivery country’s VAT', async () => {
    const cookie = await signIn(ctx.app, LUKAS);
    const res = await api().quote(cookie, [
      { productId: await productId(ctx.pool, 'Vista Saorview HD Receiver'), quantity: 1 },
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ currency: 'EUR', deliveryCountry: 'GB', vatRateBps: 2000 });
  });

  it('a quote has no side effects: no stock reserved, coupon still usable', async () => {
    const cookie = await signIn(ctx.app, OLIVER);
    const notebook = await productId(ctx.pool, 'A5 Dotted Notebook, Recycled Paper');
    await api().quote(cookie, [{ productId: notebook, quantity: 5 }], 'THANKYOU5');
    expect(await stockOf(ctx.pool, notebook)).toBe(200);
    expect(
      (await api().placeOrder(cookie, [{ productId: notebook, quantity: 1 }], { couponCode: 'THANKYOU5' })).statusCode,
    ).toBe(201);
  });
});

describe('lifecycle rules', () => {
  it('a refund leaves the customer counters unchanged and does not return the coupon', async () => {
    const { cookie, order } = await oliverOrder('A5 Dotted Notebook, Recycled Paper', { couponCode: 'THANKYOU5' });
    await api().pay(cookie, order.id);
    const afterPayment = await customerCounts(ctx.pool, OLIVER);
    await api().refund(cookie, order.id);
    expect(await customerCounts(ctx.pool, OLIVER)).toEqual(afterPayment);

    const coupons = (await api().session(cookie)).json().customer.coupons as Array<{ code: string; state: string }>;
    expect(coupons.find((c) => c.code === 'THANKYOU5')?.state).toBe('used');
  });

  it('a declined then expired order counts as abandoned, keeps its payment history and frees its coupon', async () => {
    const { cookie, order } = await oliverOrder('A5 Dotted Notebook, Recycled Paper', { couponCode: 'THANKYOU5' });
    await api().pay(cookie, order.id, 'failure');
    const before = await customerCounts(ctx.pool, OLIVER);

    await makeOverdue(ctx.pool, order.id);
    await sweepExpiredOrders(ctx.pool);

    expect((await customerCounts(ctx.pool, OLIVER)).abandoned).toBe(before.abandoned + 1);
    const detail = (await api().order(cookie, order.id)).json();
    expect(detail.paymentStatus).toBe('expired');
    expect(detail.payments).toHaveLength(1);
    expect(detail.timeline.map((e: { title: string }) => e.title)).toEqual([
      'Order placed',
      'Payment declined',
      'Payment window expired',
    ]);
    const coupons = (await api().session(cookie)).json().customer.coupons as Array<{ code: string; state: string }>;
    expect(coupons.find((c) => c.code === 'THANKYOU5')?.state).toBe('usable');
  });
});

describe('order history', () => {
  it('pages with a cursor, newest first, without gaps or repeats', async () => {
    const cookie = await signIn(ctx.app, HANNAH);
    const seen: number[] = [];
    let cursor: number | null = null;
    for (let page = 0; page < 5; page++) {
      const res = await api().orders(cookie, `?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      const body = res.json() as { orders: Array<{ number: number }>; nextCursor: number | null };
      seen.push(...body.orders.map((o) => o.number));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
  });

  it('filters by status, and an overdue order is already listed as cancelled', async () => {
    const { cookie, order } = await oliverOrder();
    const numbers = async (status: string) =>
      ((await api().orders(cookie, `?status=${status}&limit=50`)).json().orders as Array<{ number: number }>).map(
        (o) => o.number,
      );

    expect(await numbers('awaiting_payment')).toContain(order.number);
    await makeOverdue(ctx.pool, order.id); // the sweeper hasn't run
    expect(await numbers('awaiting_payment')).not.toContain(order.number);
    expect(await numbers('cancelled')).toContain(order.number);
    expect(await numbers('paid')).not.toContain(order.number);
  });
});

describe('session', () => {
  it('returns the signed-in customer with market and coupon states', async () => {
    const cookie = await signIn(ctx.app, OLIVER);
    const { customer } = (await api().session(cookie)).json();
    expect(customer).toMatchObject({ email: OLIVER, deliveryCountry: 'GB', orderCurrency: 'GBP', vatRateBps: 2000 });
    const states = Object.fromEntries(customer.coupons.map((c: { code: string; state: string }) => [c.code, c.state]));
    expect(states).toEqual({ HOMEOFFICE15: 'usable', THANKYOU5: 'usable', WELCOME10: 'used' });
  });
});
