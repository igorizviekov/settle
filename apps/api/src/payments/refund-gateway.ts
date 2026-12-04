import { config } from '../config.js';
import type { Db } from '../db.js';

export interface RefundRequest {
  idempotencyKey: string;
  orderId: string;
  amountMinor: number;
  currency: string;
  signal?: AbortSignal;
}

export interface RefundResult {
  refundId: string;
  /** True when the provider had already processed this idempotency key. */
  replayed: boolean;
}

export interface RefundGateway {
  refund(request: RefundRequest): Promise<RefundResult>;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

/**
 * Simulated payment provider. Its ledger table stands in for the provider's own database.
 * Like Stripe or Adyen, it honours idempotency keys: a repeated call returns the original result
 * and never refunds twice, which makes the at-least-once refund job safe.
 */
export function createSimulatedRefundGateway(pool: Db): RefundGateway {
  return {
    async refund({ idempotencyKey, orderId, amountMinor, currency, signal }) {
      const existing = await pool.query(`SELECT 1 FROM sim_refund_ledger WHERE idempotency_key = $1`, [idempotencyKey]);
      if (existing.rowCount) return { refundId: idempotencyKey, replayed: true };

      await sleep(config.REFUND_DELAY_MS, signal); // provider latency
      if (Math.random() < config.REFUND_FAILURE_RATE) {
        throw new Error('Simulated refund provider error: 503 Service Unavailable');
      }
      // ON CONFLICT: two overlapping calls with the same key still produce one refund.
      const inserted = await pool.query(
        `INSERT INTO sim_refund_ledger (idempotency_key, order_id, amount_minor, currency)
         VALUES ($1, $2, $3, $4) ON CONFLICT (idempotency_key) DO NOTHING`,
        [idempotencyKey, orderId, amountMinor, currency],
      );
      return { refundId: idempotencyKey, replayed: !inserted.rowCount };
    },
  };
}
