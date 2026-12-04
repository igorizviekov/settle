import type { Db, Queryable } from '../db.js';
import { withTx } from '../db.js';
import { jobKeys } from '../domain/orders.js';
import type { Mailer } from '../notifications/mailer.js';
import { orderConfirmationEmail, refundConfirmationEmail, type EmailOrder } from '../notifications/templates.js';
import type { RefundGateway } from '../payments/refund-gateway.js';
import { enqueue, type Job, type JobType } from './queue.js';

export type JobHandler = (job: Job, signal: AbortSignal) => Promise<void>;

async function loadEmailOrder(db: Queryable, orderId: string): Promise<EmailOrder | null> {
  const { rows } = await db.query(
    `SELECT o.*, c.name AS customer_name, c.email
       FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1`,
    [orderId],
  );
  const o = rows[0];
  if (!o) return null;
  const { rows: lines } = await db.query(
    `SELECT product_name, quantity, unit_price_minor, net_minor FROM order_lines WHERE order_id = $1 ORDER BY line_no`,
    [orderId],
  );
  return {
    id: o.id,
    number: o.number,
    customerName: o.customer_name,
    email: o.email,
    currency: o.currency,
    deliveryCountry: o.delivery_country,
    vatRateBps: o.vat_rate_bps,
    couponCode: o.coupon_code,
    couponDiscountBps: o.coupon_discount_bps,
    subtotalMinor: o.subtotal_minor,
    discountMinor: o.discount_minor,
    vatMinor: o.vat_minor,
    totalMinor: o.total_minor,
    createdAt: o.created_at,
    refundReason: o.refund_reason,
    lines: lines.map((l) => ({
      productName: l.product_name,
      quantity: l.quantity,
      unitPriceMinor: l.unit_price_minor,
      netMinor: l.net_minor,
    })),
  };
}

const orderIdOf = (job: Job) => {
  const id = job.payload.orderId;
  if (typeof id !== 'string') throw new Error(`Job ${job.id} has no orderId`);
  return id;
};

export function createHandlers(deps: {
  pool: Db;
  mailer: Mailer;
  refunds: RefundGateway;
}): Record<JobType, JobHandler> {
  const { pool, mailer, refunds } = deps;
  return {
    /** Runs after the payment committed; failures here never touch order or payment rows. */
    async send_order_confirmation(job) {
      const order = await loadEmailOrder(pool, orderIdOf(job));
      if (!order) return; // nothing to send for a deleted order
      await mailer.send(orderConfirmationEmail(order));
    },

    /**
     * Provider call with an idempotency key, then one transaction that marks the order refunded and
     * queues the refund email. A crash between the two steps re-runs the job, and the key makes the
     * repeat provider call a no-op, so the customer is refunded exactly once.
     */
    async process_refund(job, signal) {
      const orderId = orderIdOf(job);
      const { rows } = await pool.query<{ payment_status: string; total_minor: number; currency: string }>(
        `SELECT payment_status, total_minor, currency FROM orders WHERE id = $1`,
        [orderId],
      );
      const order = rows[0];
      if (!order || order.payment_status !== 'refund_pending') return; // already refunded, or nothing to do

      await refunds.refund({
        idempotencyKey: `refund:${orderId}`,
        orderId,
        amountMinor: order.total_minor,
        currency: order.currency,
        signal,
      });

      await withTx(pool, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE orders SET payment_status = 'refunded', status = 'refunded', refunded_at = now()
            WHERE id = $1 AND payment_status = 'refund_pending'`,
          [orderId],
        );
        if (rowCount) {
          await enqueue(tx, {
            type: 'send_refund_confirmation',
            payload: { orderId },
            dedupeKey: jobKeys.refundEmail(orderId),
          });
        }
      });
    },

    async send_refund_confirmation(job) {
      const order = await loadEmailOrder(pool, orderIdOf(job));
      if (!order) return;
      await mailer.send(refundConfirmationEmail(order));
    },
  };
}
