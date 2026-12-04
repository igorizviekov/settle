import type { Db, Tx } from '../db.js';
import { withTx } from '../db.js';

const UNPAID = `('awaiting_payment', 'failed')`;

/**
 * Expires one overdue order with its side effects, inside the caller's transaction:
 * payment → expired (so the order reads as cancelled), stock released, abandonedOrdersCount + 1. The coupon
 * is freed implicitly, because the partial unique index only covers orders that haven't expired.
 * Guarded, so it is a no-op if the order was paid or expired in the meantime.
 */
export async function expireOrder(tx: Tx, orderId: string): Promise<boolean> {
  const { rows } = await tx.query<{ customer_id: string }>(
    `UPDATE orders
        SET payment_status = 'expired', cancelled_at = expires_at
      WHERE id = $1 AND payment_status IN ${UNPAID} AND expires_at <= now()
      RETURNING customer_id`,
    [orderId],
  );
  const order = rows[0];
  if (!order) return false;

  // Release reserved stock in product-id order, the same order creation locks them in, to avoid deadlocks.
  const { rows: lines } = await tx.query<{ product_id: string; quantity: number }>(
    `SELECT product_id, quantity FROM order_lines WHERE order_id = $1 ORDER BY product_id`,
    [orderId],
  );
  for (const line of lines) {
    await tx.query(`UPDATE products SET in_stock = in_stock + $2 WHERE id = $1`, [line.product_id, line.quantity]);
  }
  await tx.query(`UPDATE customers SET abandoned_orders_count = abandoned_orders_count + 1 WHERE id = $1`, [
    order.customer_id,
  ]);
  return true;
}

/** Expires a customer's overdue orders inside an existing transaction (used before creating a new order). */
export async function expireOverdueForCustomer(tx: Tx, customerId: string): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM orders
      WHERE customer_id = $1 AND payment_status IN ${UNPAID} AND expires_at <= now()
      FOR UPDATE SKIP LOCKED`,
    [customerId],
  );
  let expired = 0;
  for (const row of rows) if (await expireOrder(tx, row.id)) expired++;
  return expired;
}

/**
 * The scheduled sweeper. Claims overdue orders one at a time with SKIP LOCKED, each in its own
 * transaction, so it is safe to run on every worker replica with no leader election, and an order
 * being paid right now (row locked) is simply skipped.
 */
export async function sweepExpiredOrders(pool: Db, batchLimit = 100): Promise<string[]> {
  const expired: string[] = [];
  for (let i = 0; i < batchLimit; i++) {
    const id = await withTx(pool, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM orders
          WHERE payment_status IN ${UNPAID} AND expires_at <= now()
          ORDER BY expires_at
          FOR UPDATE SKIP LOCKED
          LIMIT 1`,
      );
      const row = rows[0];
      if (!row) return null;
      await expireOrder(tx, row.id);
      return row.id;
    });
    if (!id) break;
    expired.push(id);
  }
  return expired;
}
