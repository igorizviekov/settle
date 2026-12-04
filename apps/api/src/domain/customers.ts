import type { Category, Country, CouponDto, CouponState, Currency, DemoAccountDto, MeDto } from '@settle/shared';
import type { Queryable } from '../db.js';
import { VAT_BPS } from './pricing.js';

export interface CustomerRow {
  id: string;
  name: string;
  email: string;
  delivery_country: Country;
  order_currency: Currency;
  completed_orders_count: number;
  abandoned_orders_count: number;
}

export async function findCustomerByEmail(db: Queryable, email: string): Promise<CustomerRow | null> {
  const { rows } = await db.query<CustomerRow>(`SELECT * FROM customers WHERE lower(email) = lower($1)`, [
    email.trim(),
  ]);
  return rows[0] ?? null;
}

export async function getCustomer(db: Queryable, id: string): Promise<CustomerRow | null> {
  const { rows } = await db.query<CustomerRow>(`SELECT * FROM customers WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

interface CouponRow {
  id: number;
  code: string;
  expired: boolean;
  discount_bps: number;
  category: Category | null;
  order_number: number | null;
  order_status: string | null;
}

/**
 * A customer's coupons with the order (if any) that used or reserved each one.
 * Reads through orders_view so an overdue, not-yet-swept order already counts as cancelled.
 */
export async function listCustomerCoupons(db: Queryable, customerId: string, code?: string): Promise<CouponRow[]> {
  const { rows } = await db.query<CouponRow>(
    `SELECT c.id, c.code, c.expired, c.discount_bps, c.category,
            o.number AS order_number, o.effective_status AS order_status
       FROM coupons c
       LEFT JOIN orders_view o ON o.coupon_id = c.id AND o.payment_status <> 'expired'
      WHERE c.customer_id = $1 AND ($2::text IS NULL OR lower(c.code) = lower($2))
      ORDER BY c.expired, c.id`,
    [customerId, code ?? null],
  );
  return rows;
}

export function couponState(row: Pick<CouponRow, 'expired' | 'order_status'>): CouponState {
  if (row.order_status === 'confirmed' || row.order_status === 'refunded') return 'used';
  if (row.order_status === 'pending') return 'in_use';
  if (row.expired) return 'expired';
  return 'usable';
}

export async function getMe(db: Queryable, customerId: string): Promise<MeDto | null> {
  const customer = await getCustomer(db, customerId);
  if (!customer) return null;
  const coupons = await listCustomerCoupons(db, customerId);
  return {
    id: customer.id,
    name: customer.name,
    email: customer.email,
    deliveryCountry: customer.delivery_country,
    orderCurrency: customer.order_currency,
    vatRateBps: VAT_BPS[customer.delivery_country],
    completedOrdersCount: customer.completed_orders_count,
    abandonedOrdersCount: customer.abandoned_orders_count,
    coupons: coupons.map((c): CouponDto => ({
      code: c.code,
      discountPercentage: c.discount_bps / 100,
      category: c.category,
      state: couponState(c),
      orderNumber: c.order_number,
    })),
  };
}

const DEMO_ACCOUNTS: Array<{ email: string; note: string }> = [
  { email: 'oliver.bennett@example.com', note: 'Established UK customer, electronics and catalogue-wide coupons' },
  { email: 'aoife.byrne@example.com', note: 'Loyal Irish customer, 23% VAT, 12.5% coupon' },
  { email: 'lukas.weber@example.net', note: 'UK delivery, billed in euros' },
  { email: 'declan.quinn@example.org', note: 'Irish delivery, billed in pounds' },
  { email: 'arjun.mehta@example.net', note: 'New customer with a welcome coupon' },
  { email: 'm.khan@example.org', note: 'Mostly abandoned orders, win-back coupon' },
  { email: 'saoirse.ryan@example.net', note: 'New customer, no coupons' },
];

export async function listDemoAccounts(db: Queryable): Promise<DemoAccountDto[]> {
  const { rows } = await db.query<CustomerRow>(`SELECT * FROM customers WHERE lower(email) = ANY($1)`, [
    DEMO_ACCOUNTS.map((a) => a.email),
  ]);
  return DEMO_ACCOUNTS.flatMap((a) => {
    const c = rows.find((r) => r.email.toLowerCase() === a.email);
    return c
      ? [
          {
            name: c.name,
            email: c.email,
            deliveryCountry: c.delivery_country,
            orderCurrency: c.order_currency,
            note: a.note,
          },
        ]
      : [];
  });
}
