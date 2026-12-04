import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Category, Country, Currency, RefundReason } from '@settle/shared';
import type { Db } from './db.js';
import { withTx } from './db.js';
import { insertLines, jobKeys } from './domain/orders.js';
import { priceOrder } from './domain/pricing.js';

/** Shapes of the existing system's customer and product export, plus our order history. */
interface SeedCustomer {
  id: string;
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  discountCoupons: Array<{ code: string; expired: boolean; discountPercentage: number; category: Category | null }>;
}

interface SeedProduct {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: Category | null;
  priceList: { gbpMinor?: number; eurMinor?: number };
}

interface SeedOrder {
  id: string;
  number: number;
  customerId: string;
  createdAt: string;
  items: Array<{ productId: string; quantity: number }>;
  couponCode: string | null;
  outcome: 'paid' | 'refunded' | 'expired';
  paymentAttempts: Array<{ outcome: 'succeeded' | 'failed'; failureReason?: string; at: string }>;
  refund?: { reason: RefundReason; requestedAt: string; completedAt: string };
}

const BANKS_BY_COUNTRY: Record<Country, string[]> = {
  GB: ['Barclays', 'HSBC', 'Lloyds', 'NatWest', 'Monzo', 'Nationwide', 'Santander', 'Starling', 'First Direct'],
  IE: ['AIB', 'Bank of Ireland', 'Permanent TSB', 'Revolut'],
};

/** Each customer pays from the same bank, picked deterministically from their id. */
function bankFor(customer: SeedCustomer): string {
  const banks = BANKS_BY_COUNTRY[customer.deliveryCountry];
  const hash = [...customer.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return banks[hash % banks.length]!;
}

const plusSeconds = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString();

export async function loadSeed(pool: Db, dir: string, log: (msg: string) => void = console.log): Promise<void> {
  const read = <T>(file: string): T => JSON.parse(readFileSync(join(dir, file), 'utf8')) as T;
  const customers = read<SeedCustomer[]>('customers.json');
  const products = read<SeedProduct[]>('products.json');
  const orders = read<SeedOrder[]>('orders.json');

  await withTx(pool, async (tx) => {
    const couponIds = new Map<string, number>(); // `${customerId}:${lower(code)}` → id
    for (const c of customers) {
      await tx.query(
        `INSERT INTO customers (id, name, email, delivery_country, order_currency, completed_orders_count, abandoned_orders_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [c.id, c.name, c.email, c.deliveryCountry, c.orderCurrency, c.completedOrdersCount, c.abandonedOrdersCount],
      );
      for (const k of c.discountCoupons) {
        const { rows } = await tx.query<{ id: number }>(
          `INSERT INTO coupons (customer_id, code, expired, discount_bps, category) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [c.id, k.code, k.expired, Math.round(k.discountPercentage * 100), k.category],
        );
        couponIds.set(`${c.id}:${k.code.toLowerCase()}`, rows[0]!.id);
      }
    }

    for (const p of products) {
      await tx.query(
        `INSERT INTO products (id, name, short_description, in_stock, allow_selling_when_out_of_stock, category,
                               price_gbp_minor, price_eur_minor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          p.id,
          p.name,
          p.shortDescription,
          p.inStock,
          p.allowSellingWhenOutOfStock,
          p.category,
          p.priceList.gbpMinor ?? null,
          p.priceList.eurMinor ?? null,
        ],
      );
    }

    const customerById = new Map(customers.map((c) => [c.id, c]));
    const productById = new Map(products.map((p) => [p.id, p]));

    for (const o of [...orders].sort((a, b) => a.number - b.number)) {
      const customer = customerById.get(o.customerId)!;
      const coupon = o.couponCode ? customer.discountCoupons.find((k) => k.code === o.couponCode)! : null;
      const breakdown = priceOrder({
        currency: customer.orderCurrency,
        deliveryCountry: customer.deliveryCountry,
        coupon: coupon
          ? { code: coupon.code, discountBps: Math.round(coupon.discountPercentage * 100), category: coupon.category }
          : null,
        lines: o.items.map((i) => {
          const p = productById.get(i.productId)!;
          const price = customer.orderCurrency === 'GBP' ? p.priceList.gbpMinor : p.priceList.eurMinor;
          return {
            productId: p.id,
            productName: p.name,
            category: p.category,
            unitPriceMinor: price!,
            quantity: i.quantity,
          };
        }),
      });

      const paidAt = o.paymentAttempts.find((a) => a.outcome === 'succeeded')?.at ?? null;
      const expiresAt = plusSeconds(o.createdAt, 600);
      const [status, paymentStatus] =
        o.outcome === 'paid'
          ? ['confirmed', 'paid']
          : o.outcome === 'refunded'
            ? ['refunded', 'refunded']
            : ['cancelled', 'expired'];

      await tx.query(
        `INSERT INTO orders (id, number, customer_id, status, payment_status, currency, delivery_country, vat_rate_bps,
                             coupon_id, coupon_code, coupon_discount_bps, coupon_category,
                             subtotal_minor, discount_minor, vat_minor, total_minor,
                             created_at, expires_at, paid_at, cancelled_at, refund_reason, refund_requested_at, refunded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
        [
          o.id,
          o.number,
          o.customerId,
          status,
          paymentStatus,
          breakdown.currency,
          breakdown.deliveryCountry,
          breakdown.vatRateBps,
          coupon ? couponIds.get(`${o.customerId}:${coupon.code.toLowerCase()}`) : null,
          coupon?.code ?? null,
          coupon ? Math.round(coupon.discountPercentage * 100) : null,
          coupon?.category ?? null,
          breakdown.subtotalMinor,
          breakdown.discountMinor,
          breakdown.vatMinor,
          breakdown.totalMinor,
          o.createdAt,
          expiresAt,
          paidAt,
          o.outcome === 'expired' ? expiresAt : null,
          o.refund?.reason ?? null,
          o.refund?.requestedAt ?? null,
          o.refund?.completedAt ?? null,
        ],
      );
      await insertLines(tx, o.id, breakdown);

      const bank = bankFor(customer);
      for (const a of o.paymentAttempts) {
        await tx.query(
          `INSERT INTO payments (order_id, outcome, bank, failure_reason, amount_minor, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [o.id, a.outcome, bank, a.failureReason ?? null, breakdown.totalMinor, a.at],
        );
      }

      // History of the background work that already happened for these orders.
      const doneJob = (type: string, key: string, at: string) =>
        tx.query(
          `INSERT INTO jobs (type, payload, dedupe_key, status, attempts, max_attempts, run_at, created_at, completed_at)
           VALUES ($1, $2, $3, 'done', 1, 10, $4, $4, $5)`,
          [type, JSON.stringify({ orderId: o.id }), key, at, plusSeconds(at, 3)],
        );
      if (paidAt) await doneJob('send_order_confirmation', jobKeys.confirmation(o.id), paidAt);
      if (o.refund) {
        await doneJob('process_refund', jobKeys.refund(o.id), o.refund.requestedAt);
        await doneJob('send_refund_confirmation', jobKeys.refundEmail(o.id), o.refund.completedAt);
        await tx.query(
          `INSERT INTO sim_refund_ledger (idempotency_key, order_id, amount_minor, currency, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [`refund:${o.id}`, o.id, breakdown.totalMinor, breakdown.currency, o.refund.completedAt],
        );
      }
    }

    // New orders continue numbering after the imported history.
    await tx.query(`SELECT setval(pg_get_serial_sequence('orders', 'number'), (SELECT max(number) FROM orders))`);
  });

  log(`Seeded ${customers.length} customers, ${products.length} products and ${orders.length} historical orders.`);
}
