// The background job runner and email content, against a real Postgres.
import { describe, expect, it } from 'vitest';
import { jobKeys } from '../src/domain/orders.js';
import { createHandlers, type JobHandler } from '../src/jobs/handlers.js';
import { enqueue, type Job, type JobType } from '../src/jobs/queue.js';
import { JobRunner } from '../src/jobs/runner.js';
import { createLogger } from '../src/logger.js';
import type { Email } from '../src/notifications/mailer.js';
import { createSimulatedRefundGateway } from '../src/payments/refund-gateway.js';
import { apiClient, productId, signIn, useTestContext, waitFor } from './helpers.js';

const ctx = useTestContext();
const log = createLogger('test');

function runner(handler: JobHandler, opts: { timeoutMs?: number } = {}) {
  const handlers = {
    send_order_confirmation: handler,
    process_refund: handler,
    send_refund_confirmation: handler,
  } as Record<JobType, JobHandler>;
  return new JobRunner(
    ctx.pool,
    handlers,
    { workerId: 'test-worker', concurrency: 2, leaseMs: 5000, timeoutMs: opts.timeoutMs ?? 2000, pollIntervalMs: 20 },
    log,
  );
}

const jobByKey = async (key: string) =>
  (await ctx.pool.query<Job>(`SELECT * FROM jobs WHERE dedupe_key = $1`, [key])).rows[0]!;

describe('job runner', () => {
  it('runs a due job and marks it done', async () => {
    const seen: unknown[] = [];
    await enqueue(ctx.pool, { type: 'send_order_confirmation', payload: { orderId: 'a' }, dedupeKey: 'test:ok' });
    const r = runner(async (job) => void seen.push(job.payload));
    r.start();
    const job = await waitFor(async () => {
      const j = await jobByKey('test:ok');
      return j.status === 'done' ? j : null;
    });
    await r.stop();
    expect(seen).toEqual([{ orderId: 'a' }]);
    expect(job.attempts).toBe(1);
    expect(job.completed_at).not.toBeNull();
  });

  it('times out a hanging handler and dead-letters the job once attempts are used up', async () => {
    await enqueue(ctx.pool, { type: 'send_order_confirmation', payload: {}, dedupeKey: 'test:hang', maxAttempts: 1 });
    const r = runner(() => new Promise(() => undefined), { timeoutMs: 50 });
    r.start();
    const job = await waitFor(async () => {
      const j = await jobByKey('test:hang');
      return j.status === 'dead' ? j : null;
    });
    await r.stop();
    expect(job.last_error).toMatch(/Timed out after 50 ms/);
  });

  it('gives up on a job that keeps crashing workers instead of looping forever', async () => {
    let calls = 0;
    await enqueue(ctx.pool, {
      type: 'send_order_confirmation',
      payload: {},
      dedupeKey: 'test:crashloop',
      maxAttempts: 2,
    });
    // Simulate two crashed workers: attempts used up, lease expired.
    await ctx.pool.query(
      `UPDATE jobs SET status = 'running', attempts = 2, locked_until = now() - interval '1 second' WHERE dedupe_key = 'test:crashloop'`,
    );
    const r = runner(async () => void calls++);
    r.start();
    const job = await waitFor(async () => {
      const j = await jobByKey('test:crashloop');
      return j.status === 'dead' ? j : null;
    });
    await r.stop();
    expect(calls).toBe(0);
    expect(job.last_error).toMatch(/Exceeded max attempts/);
  });
});

describe('notifications', () => {
  it('a confirmation email that keeps failing leaves the order paid, and the customer can resend it', async () => {
    const api = apiClient(ctx.app);
    const cookie = await signIn(ctx.app, 'oliver.bennett@example.com');
    const mouse = await productId(ctx.pool, 'Glide Wireless Ergonomic Mouse');
    const order = (await api.placeOrder(cookie, [{ productId: mouse, quantity: 1 }])).json();
    await api.pay(cookie, order.id);
    await ctx.pool.query(`UPDATE jobs SET max_attempts = 1 WHERE dedupe_key = $1`, [jobKeys.confirmation(order.id)]);

    const failing = createHandlers({
      pool: ctx.pool,
      mailer: {
        send: async () => {
          throw new Error('SMTP 421 service unavailable');
        },
      },
      refunds: createSimulatedRefundGateway(ctx.pool),
    });
    const r = runner(failing.send_order_confirmation);
    r.start();
    await waitFor(async () => (await jobByKey(jobKeys.confirmation(order.id))).status === 'dead');
    await r.stop();

    const detail = (await api.order(cookie, order.id)).json();
    expect(detail.paymentStatus).toBe('paid');
    expect(detail.status).toBe('confirmed');
    expect(detail.confirmationEmail.status).toBe('failed');
    expect(detail.availableActions).toContain('resend_confirmation');

    const resend = await ctx.app.inject({
      method: 'POST',
      url: `/api/orders/${order.id}/confirmation-email`,
      headers: { cookie },
    });
    expect(resend.statusCode).toBe(202);
    expect((await jobByKey(jobKeys.confirmation(order.id))).status).toBe('queued');
  });

  it('sends a refund confirmation with the amount, reason and coupon note', async () => {
    const sent: Email[] = [];
    const api = apiClient(ctx.app);
    const cookie = await signIn(ctx.app, 'oliver.bennett@example.com');
    const order = (
      await api.placeOrder(
        cookie,
        [{ productId: await productId(ctx.pool, 'Glide Wireless Ergonomic Mouse'), quantity: 1 }],
        {
          couponCode: 'THANKYOU5',
        },
      )
    ).json();
    await api.pay(cookie, order.id);
    await api.refund(cookie, order.id);

    const handlers = createHandlers({
      pool: ctx.pool,
      mailer: { send: async (e) => void sent.push(e) },
      refunds: createSimulatedRefundGateway(ctx.pool),
    });
    const signal = new AbortController().signal;
    await handlers.process_refund({ payload: { orderId: order.id } } as unknown as Job, signal);
    expect((await jobByKey(jobKeys.refundEmail(order.id))).status).toBe('queued');
    await handlers.send_refund_confirmation({ payload: { orderId: order.id } } as unknown as Job, signal);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe(`Refund issued for order #${order.number}`);
    expect(sent[0]!.html).toContain('Changed my mind');
    expect(sent[0]!.html).toContain('THANKYOU5');
    expect(sent[0]!.html).toContain('Total refunded');
    expect(sent[0]!.messageId).toBe(`<order-${order.id}-refund@settle.test>`);
  });
});
