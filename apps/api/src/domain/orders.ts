import { createHash, randomUUID } from 'node:crypto';
import {
  formatMoney,
  PAYMENT_FAILURE_LABELS,
  REFUND_REASON_LABELS,
  type BreakdownDto,
  type Category,
  type Country,
  type Currency,
  type EmailStatusDto,
  type OrderAction,
  type OrderDetailDto,
  type OrderFilter,
  type OrderListDto,
  type OrderStatus,
  type PaymentFailureReason,
  type PaymentStatus,
  type RefundReason,
  type TimelineEventDto,
} from '@settle/shared';
import { config } from '../config.js';
import type { Db, Queryable, Tx } from '../db.js';
import { uniqueViolation, withTx } from '../db.js';
import { AppError, errors } from '../errors.js';
import { enqueue, requeueDeadJob, type Job } from '../jobs/queue.js';
import { MAX_LINE_QUANTITY, priceIn, type ProductRow } from './catalog.js';
import { couponState, getCustomer, listCustomerCoupons, type CustomerRow } from './customers.js';
import { expireOverdueForCustomer } from './expiry.js';
import { couponAppliesTo, priceOrder, type PricingCoupon, type PricingLine } from './pricing.js';

export interface OrderItemInput {
  productId: string;
  quantity: number;
}

export interface OrderInput {
  items: OrderItemInput[];
  couponCode?: string | null;
}

/** Placing an order also takes the customer's email, as the brief requires; it must match the session. */
export interface CreateOrderInput extends OrderInput {
  email: string;
}

export const jobKeys = {
  confirmation: (orderId: string) => `order:${orderId}:confirmation`,
  refund: (orderId: string) => `order:${orderId}:refund`,
  refundEmail: (orderId: string) => `order:${orderId}:refund-email`,
};

// ---------------------------------------------------------------------------
// Drafting: validation + pricing, shared by quote and create
// ---------------------------------------------------------------------------

/**
 * What an idempotency key is bound to: the merged basket (line order ignored) and the coupon.
 * Reusing a key for a different request is a client bug, so it is rejected rather than
 * silently answered with the earlier order.
 */
export function requestFingerprint(input: OrderInput): string {
  const items = mergeItems(input.items).sort((a, b) => a.productId.localeCompare(b.productId));
  const coupon = input.couponCode?.trim().toLowerCase() || null;
  return createHash('sha256').update(JSON.stringify({ items, coupon })).digest('hex');
}

/** Merges duplicate lines, keeping the first-seen order. */
export function mergeItems(items: OrderItemInput[]): OrderItemInput[] {
  const merged = new Map<string, number>();
  for (const item of items) merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  return [...merged].map(([productId, quantity]) => {
    if (quantity > MAX_LINE_QUANTITY) {
      throw new AppError(400, 'VALIDATION_ERROR', `At most ${MAX_LINE_QUANTITY} of one item per order`);
    }
    return { productId, quantity };
  });
}

interface Draft {
  customer: CustomerRow;
  breakdown: BreakdownDto;
  coupon: (PricingCoupon & { id: number }) | null;
}

async function buildDraft(db: Queryable, customer: CustomerRow, input: OrderInput): Promise<Draft> {
  const items = mergeItems(input.items);
  const currency = customer.order_currency;
  const { rows: products } = await db.query<ProductRow>(`SELECT * FROM products WHERE id = ANY($1)`, [
    items.map((i) => i.productId),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));

  const lines: PricingLine[] = items.map((item) => {
    const product = byId.get(item.productId);
    if (!product) throw errors.productNotFound(item.productId);
    const unitPriceMinor = priceIn(product, currency);
    if (unitPriceMinor == null) throw errors.productUnavailableInCurrency(product.id, product.name, currency);
    // Advisory for quotes; the conditional decrement at creation is the authoritative check.
    if (!product.allow_selling_when_out_of_stock && product.in_stock < item.quantity) {
      throw errors.insufficientStock(product.id, product.name, product.in_stock);
    }
    return {
      productId: product.id,
      productName: product.name,
      category: product.category,
      unitPriceMinor,
      quantity: item.quantity,
    };
  });

  let coupon: Draft['coupon'] = null;
  const code = input.couponCode?.trim();
  if (code) {
    const row = (await listCustomerCoupons(db, customer.id, code))[0];
    if (!row) throw errors.couponInvalid(code);
    const state = couponState(row);
    if (state === 'used') throw errors.couponInUse(row.code, row.order_number, true);
    if (state === 'in_use') throw errors.couponInUse(row.code, row.order_number, false);
    if (state === 'expired') throw errors.couponExpired(row.code);
    coupon = { id: row.id, code: row.code, discountBps: row.discount_bps, category: row.category };
    if (!lines.some((l) => couponAppliesTo(coupon!, l.category))) {
      throw errors.couponNotApplicable(row.code, row.category ?? 'any item');
    }
  }

  return {
    customer,
    coupon,
    breakdown: priceOrder({ currency, deliveryCountry: customer.delivery_country, lines, coupon }),
  };
}

async function requireCustomer(db: Queryable, customerId: string): Promise<CustomerRow> {
  const customer = await getCustomer(db, customerId);
  if (!customer) throw errors.unauthenticated();
  return customer;
}

/** Side-effect free preview: reserves nothing and never counts as an abandoned order. */
export async function quoteOrder(db: Db, customerId: string, input: OrderInput): Promise<BreakdownDto> {
  const customer = await requireCustomer(db, customerId);
  return (await buildDraft(db, customer, input)).breakdown;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function createOrder(
  pool: Db,
  customerId: string,
  input: CreateOrderInput,
  idempotencyKey: string | null,
): Promise<{ orderId: string; created: boolean }> {
  const fingerprint = requestFingerprint(input);
  try {
    return await withTx(pool, async (tx) => {
      const customer = await requireCustomer(tx, customerId);
      if (input.email.trim().toLowerCase() !== customer.email.toLowerCase()) throw errors.emailMismatch(customer.email);
      if (idempotencyKey) {
        const existing = await findByIdempotencyKey(tx, customerId, idempotencyKey, fingerprint);
        if (existing) return { orderId: existing, created: false };
      }
      // Free this customer's coupons and stock held by overdue orders the sweeper hasn't reached yet.
      await expireOverdueForCustomer(tx, customerId);

      const draft = await buildDraft(tx, customer, input);
      const { breakdown, coupon } = draft;

      // Reserve stock atomically, in product-id order so concurrent orders lock rows consistently.
      for (const line of [...breakdown.lines].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const { rowCount } = await tx.query(
          `UPDATE products SET in_stock = in_stock - $2
            WHERE id = $1 AND (allow_selling_when_out_of_stock OR in_stock >= $2)`,
          [line.productId, line.quantity],
        );
        if (!rowCount) {
          const { rows } = await tx.query<{ in_stock: number }>(`SELECT in_stock FROM products WHERE id = $1`, [
            line.productId,
          ]);
          throw errors.insufficientStock(line.productId, line.productName, rows[0]?.in_stock ?? 0);
        }
      }

      const orderId = randomUUID();
      await tx.query(
        `INSERT INTO orders (id, customer_id, idempotency_key, idempotency_fingerprint, payment_status,
                             currency, delivery_country, vat_rate_bps,
                             coupon_id, coupon_code, coupon_discount_bps, coupon_category,
                             subtotal_minor, discount_minor, vat_minor, total_minor, expires_at)
         VALUES ($1, $2, $3, $4, 'awaiting_payment', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 now() + $16 * interval '1 minute')`,
        [
          orderId,
          customerId,
          idempotencyKey,
          idempotencyKey ? fingerprint : null,
          breakdown.currency,
          breakdown.deliveryCountry,
          breakdown.vatRateBps,
          coupon?.id ?? null,
          coupon?.code ?? null,
          coupon?.discountBps ?? null,
          coupon?.category ?? null,
          breakdown.subtotalMinor,
          breakdown.discountMinor,
          breakdown.vatMinor,
          breakdown.totalMinor,
          config.ORDER_TTL_MINUTES,
        ],
      );
      await insertLines(tx, orderId, breakdown);
      return { orderId, created: true };
    });
  } catch (err) {
    const constraint = uniqueViolation(err);
    if (constraint === 'orders_idempotency_key' && idempotencyKey) {
      // A concurrent request with the same key won the race: return its order.
      const existing = await findByIdempotencyKey(pool, customerId, idempotencyKey, fingerprint);
      if (existing) return { orderId: existing, created: false };
    }
    if (constraint === 'orders_coupon_active') {
      // Another order grabbed the same coupon between our check and our insert.
      const code = input.couponCode?.trim() ?? '';
      const row = (await listCustomerCoupons(pool, customerId, code))[0];
      throw errors.couponInUse(code, row?.order_number ?? null, row ? couponState(row) === 'used' : false);
    }
    throw err;
  }
}

async function findByIdempotencyKey(
  db: Queryable,
  customerId: string,
  key: string,
  fingerprint: string,
): Promise<string | null> {
  const { rows } = await db.query<{ id: string; idempotency_fingerprint: string | null }>(
    `SELECT id, idempotency_fingerprint FROM orders WHERE customer_id = $1 AND idempotency_key = $2`,
    [customerId, key],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.idempotency_fingerprint && row.idempotency_fingerprint !== fingerprint) throw errors.idempotencyKeyReused();
  return row.id;
}

export async function insertLines(tx: Tx, orderId: string, breakdown: BreakdownDto): Promise<void> {
  for (const [i, line] of breakdown.lines.entries()) {
    await tx.query(
      `INSERT INTO order_lines (order_id, line_no, product_id, product_name, category, unit_price_minor, quantity,
                                net_minor, discount_minor, vat_minor, total_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        orderId,
        i + 1,
        line.productId,
        line.productName,
        line.category,
        line.unitPriceMinor,
        line.quantity,
        line.netMinor,
        line.discountMinor,
        line.vatMinor,
        line.totalMinor,
      ],
    );
  }
}

interface LockedOrder {
  id: string;
  payment_status: PaymentStatus;
  total_minor: number;
  overdue: boolean;
}

async function lockOrder(tx: Tx, customerId: string, orderId: string): Promise<LockedOrder> {
  const { rows } = await tx.query<LockedOrder>(
    `SELECT id, payment_status, total_minor, expires_at <= now() AS overdue
       FROM orders WHERE id = $1 AND customer_id = $2
       FOR UPDATE`,
    [orderId, customerId],
  );
  if (!rows[0]) throw errors.orderNotFound();
  return rows[0];
}

const UNPAID: PaymentStatus[] = ['awaiting_payment', 'failed'];

/**
 * Records a simulated pay-by-bank attempt. The row lock plus the expires_at guard make a
 * payment and the expiry sweeper mutually exclusive: exactly one of them wins.
 */
export async function payOrder(
  pool: Db,
  customerId: string,
  orderId: string,
  attempt: { outcome: 'success' | 'failure'; bank: string; failureReason?: PaymentFailureReason },
): Promise<void> {
  await withTx(pool, async (tx) => {
    const order = await lockOrder(tx, customerId, orderId);
    if (order.payment_status === 'expired' || (UNPAID.includes(order.payment_status) && order.overdue)) {
      throw errors.orderExpired();
    }
    if (!UNPAID.includes(order.payment_status)) {
      throw errors.invalidTransition(`The order's payment status is ${order.payment_status.replace('_', ' ')}`);
    }
    const succeeded = attempt.outcome === 'success';
    await tx.query(
      `INSERT INTO payments (order_id, outcome, bank, failure_reason, amount_minor) VALUES ($1, $2, $3, $4, $5)`,
      [
        orderId,
        succeeded ? 'succeeded' : 'failed',
        attempt.bank,
        succeeded ? null : (attempt.failureReason ?? 'rejected_by_bank'),
        order.total_minor,
      ],
    );
    if (!succeeded) {
      await tx.query(`UPDATE orders SET payment_status = 'failed' WHERE id = $1`, [orderId]);
      return;
    }
    const { rowCount } = await tx.query(
      `UPDATE orders SET payment_status = 'paid', paid_at = now()
        WHERE id = $1 AND payment_status IN ('awaiting_payment', 'failed') AND expires_at > now()`,
      [orderId],
    );
    if (!rowCount) throw errors.orderExpired();
    await tx.query(
      `UPDATE customers SET completed_orders_count = completed_orders_count + 1
        WHERE id = $1`,
      [customerId],
    );
    // Same transaction as the payment: the email is queued if and only if the payment committed.
    await enqueue(tx, {
      type: 'send_order_confirmation',
      payload: { orderId },
      dedupeKey: jobKeys.confirmation(orderId),
    });
  });
}

/** Self-service, auto-approved full refund. Processing happens in the worker. */
export async function requestRefund(
  pool: Db,
  customerId: string,
  orderId: string,
  reason: RefundReason,
): Promise<void> {
  await withTx(pool, async (tx) => {
    const order = await lockOrder(tx, customerId, orderId);
    if (order.payment_status !== 'paid') {
      throw errors.invalidTransition('Only paid orders can be refunded, and each order only once');
    }
    await tx.query(
      `UPDATE orders SET payment_status = 'refund_pending', refund_reason = $2, refund_requested_at = now()
        WHERE id = $1`,
      [orderId, reason],
    );
    await enqueue(tx, { type: 'process_refund', payload: { orderId }, dedupeKey: jobKeys.refund(orderId) });
  });
}

export async function resendConfirmation(pool: Db, customerId: string, orderId: string): Promise<void> {
  await assertOwnership(pool, customerId, orderId);
  const requeued = await requeueDeadJob(pool, jobKeys.confirmation(orderId));
  if (!requeued) throw errors.invalidTransition('The confirmation email is only resent after delivery has failed');
}

async function assertOwnership(db: Queryable, customerId: string, orderId: string): Promise<void> {
  const { rowCount } = await db.query(`SELECT 1 FROM orders WHERE id = $1 AND customer_id = $2`, [orderId, customerId]);
  if (!rowCount) throw errors.orderNotFound();
}

// ---------------------------------------------------------------------------
// Queries (always through orders_view, so overdue orders already read as expired)
// ---------------------------------------------------------------------------

const FILTER_SQL: Record<OrderFilter, string> = {
  awaiting_payment: `o.effective_payment_status IN ('awaiting_payment', 'failed')`,
  paid: `o.effective_payment_status IN ('paid', 'refund_pending')`,
  refunded: `o.effective_payment_status = 'refunded'`,
  cancelled: `o.effective_status = 'cancelled'`,
};

export async function listOrders(
  db: Queryable,
  customerId: string,
  opts: { filter?: OrderFilter; cursor?: number; limit: number },
): Promise<OrderListDto> {
  const where = opts.filter ? `AND ${FILTER_SQL[opts.filter]}` : '';
  const { rows } = await db.query<{
    id: string;
    number: number;
    created_at: Date;
    expires_at: Date;
    effective_status: OrderStatus;
    effective_payment_status: PaymentStatus;
    currency: Currency;
    total_minor: number;
    item_count: number;
    item_names: string[];
  }>(
    `SELECT o.id, o.number, o.created_at, o.expires_at, o.effective_status, o.effective_payment_status,
            o.currency, o.total_minor,
            (SELECT coalesce(sum(l.quantity), 0)::int FROM order_lines l WHERE l.order_id = o.id) AS item_count,
            (SELECT array_agg(l.product_name ORDER BY l.line_no) FROM order_lines l WHERE l.order_id = o.id) AS item_names
       FROM orders_view o
      WHERE o.customer_id = $1 AND ($2::bigint IS NULL OR o.number < $2) ${where}
      ORDER BY o.number DESC
      LIMIT $3`,
    [customerId, opts.cursor ?? null, opts.limit + 1],
  );
  const page = rows.slice(0, opts.limit);
  return {
    orders: page.map((r) => ({
      id: r.id,
      number: r.number,
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      status: r.effective_status,
      paymentStatus: r.effective_payment_status,
      currency: r.currency,
      totalMinor: r.total_minor,
      itemCount: r.item_count,
      itemNames: r.item_names ?? [],
    })),
    nextCursor: rows.length > opts.limit ? (page.at(-1)?.number ?? null) : null,
  };
}

interface OrderViewRow {
  id: string;
  number: number;
  customer_id: string;
  currency: Currency;
  delivery_country: Country;
  vat_rate_bps: number;
  coupon_code: string | null;
  coupon_discount_bps: number | null;
  coupon_category: Category | null;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
  created_at: Date;
  expires_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
  refund_reason: RefundReason | null;
  refund_requested_at: Date | null;
  refunded_at: Date | null;
  effective_status: OrderStatus;
  effective_payment_status: PaymentStatus;
  email: string;
  server_now: Date;
}

interface LineRow {
  product_id: string;
  product_name: string;
  category: Category | null;
  unit_price_minor: number;
  quantity: number;
  net_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
}

interface PaymentRow {
  created_at: Date;
  outcome: 'succeeded' | 'failed';
  bank: string | null;
  failure_reason: PaymentFailureReason | null;
  amount_minor: number;
}

export async function getOrderDetail(db: Queryable, customerId: string, orderId: string): Promise<OrderDetailDto> {
  const { rows } = await db.query<OrderViewRow>(
    `SELECT o.*, c.email, now() AS server_now
       FROM orders_view o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1 AND o.customer_id = $2`,
    [orderId, customerId],
  );
  const order = rows[0];
  if (!order) throw errors.orderNotFound();

  const [lines, payments, jobs] = await Promise.all([
    db.query<LineRow>(`SELECT * FROM order_lines WHERE order_id = $1 ORDER BY line_no`, [orderId]),
    db.query<PaymentRow>(`SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id`, [orderId]),
    db.query<Job>(`SELECT * FROM jobs WHERE dedupe_key = ANY($1)`, [
      [jobKeys.confirmation(orderId), jobKeys.refund(orderId), jobKeys.refundEmail(orderId)],
    ]),
  ]);
  const jobByKey = (key: string) => jobs.rows.find((j) => j.dedupe_key === key) ?? null;
  return toOrderDetail(order, lines.rows, payments.rows, {
    confirmation: jobByKey(jobKeys.confirmation(orderId)),
    refund: jobByKey(jobKeys.refund(orderId)),
    refundEmail: jobByKey(jobKeys.refundEmail(orderId)),
  });
}

/** Customer-facing delivery status. Raw provider errors stay in the jobs table and logs. */
export function emailStatus(job: Job | null): EmailStatusDto {
  if (!job) return { status: 'none', attempts: 0, sentAt: null };
  const status =
    job.status === 'done'
      ? 'sent'
      : job.status === 'dead'
        ? 'failed'
        : job.attempts > 0 && job.last_error
          ? 'retrying'
          : 'queued';
  return { status, attempts: job.attempts, sentAt: job.completed_at?.toISOString() ?? null };
}

export function availableActions(paymentStatus: PaymentStatus, confirmationJob: Job | null): OrderAction[] {
  const actions: OrderAction[] = [];
  if (paymentStatus === 'awaiting_payment' || paymentStatus === 'failed') actions.push('pay');
  if (paymentStatus === 'paid') actions.push('refund');
  if (confirmationJob?.status === 'dead') actions.push('resend_confirmation');
  return actions;
}

function emailEvent(job: Job | null, kind: 'Confirmation' | 'Refund', to: string): TimelineEventDto | null {
  if (!job) return null;
  const status = emailStatus(job);
  const at = (job.completed_at ?? job.created_at).toISOString();
  switch (status.status) {
    case 'sent':
      return { at, title: `${kind} email sent`, detail: `To ${to}`, tone: 'success' };
    case 'failed':
      return {
        at,
        title: `${kind} email not delivered`,
        detail: `Delivery failed after ${job.attempts} attempts`,
        tone: 'error',
      };
    case 'retrying':
      return {
        at,
        title: `${kind} email delayed`,
        detail: `Attempt ${job.attempts} failed, retrying automatically`,
        tone: 'warning',
      };
    default:
      return { at, title: `${kind} email queued`, detail: null, tone: 'pending' };
  }
}

function toOrderDetail(
  order: OrderViewRow,
  lines: LineRow[],
  payments: PaymentRow[],
  jobs: { confirmation: Job | null; refund: Job | null; refundEmail: Job | null },
): OrderDetailDto {
  const status = order.effective_payment_status;
  const money = (minor: number) => formatMoney(minor, order.currency);
  const itemCount = lines.reduce((n, l) => n + l.quantity, 0);

  const timeline: TimelineEventDto[] = [
    {
      at: order.created_at.toISOString(),
      title: 'Order placed',
      detail: `${itemCount} ${itemCount === 1 ? 'item' : 'items'} · ${money(order.total_minor)}`,
      tone: 'info',
    },
    ...payments.map((p): TimelineEventDto =>
      p.outcome === 'succeeded'
        ? {
            at: p.created_at.toISOString(),
            title: 'Payment received',
            detail: `Paid by bank${p.bank ? ` · ${p.bank}` : ''}`,
            tone: 'success',
          }
        : {
            at: p.created_at.toISOString(),
            title: 'Payment declined',
            detail: [p.failure_reason ? PAYMENT_FAILURE_LABELS[p.failure_reason] : null, p.bank]
              .filter(Boolean)
              .join(' · '),
            tone: 'error',
          },
    ),
  ];
  if (status === 'expired') {
    timeline.push({
      at: (order.cancelled_at ?? order.expires_at).toISOString(),
      title: 'Payment window expired',
      detail: 'Order cancelled and items released',
      tone: 'warning',
    });
  }
  const confirmation = emailEvent(jobs.confirmation, 'Confirmation', order.email);
  if (confirmation) timeline.push(confirmation);
  if (order.refund_requested_at) {
    timeline.push({
      at: order.refund_requested_at.toISOString(),
      title: 'Refund requested',
      detail: order.refund_reason ? REFUND_REASON_LABELS[order.refund_reason] : null,
      tone: 'info',
    });
  }
  if (order.refunded_at) {
    timeline.push({
      at: order.refunded_at.toISOString(),
      title: 'Refund issued',
      detail: `${money(order.total_minor)} returned to your bank account`,
      tone: 'success',
    });
  }
  const refundEmail = emailEvent(jobs.refundEmail, 'Refund', order.email);
  if (refundEmail) timeline.push(refundEmail);
  timeline.sort((a, b) => a.at.localeCompare(b.at));

  return {
    id: order.id,
    number: order.number,
    status: order.effective_status,
    paymentStatus: status,
    currency: order.currency,
    deliveryCountry: order.delivery_country,
    vatRateBps: order.vat_rate_bps,
    coupon:
      order.coupon_code && order.coupon_discount_bps != null
        ? {
            code: order.coupon_code,
            discountPercentage: order.coupon_discount_bps / 100,
            category: order.coupon_category,
          }
        : null,
    lines: lines.map((l) => ({
      productId: l.product_id,
      productName: l.product_name,
      category: l.category,
      unitPriceMinor: l.unit_price_minor,
      quantity: l.quantity,
      netMinor: l.net_minor,
      discountMinor: l.discount_minor,
      vatMinor: l.vat_minor,
      totalMinor: l.total_minor,
    })),
    subtotalMinor: order.subtotal_minor,
    discountMinor: order.discount_minor,
    vatMinor: order.vat_minor,
    totalMinor: order.total_minor,
    createdAt: order.created_at.toISOString(),
    expiresAt: order.expires_at.toISOString(),
    paidAt: order.paid_at?.toISOString() ?? null,
    cancelledAt: order.cancelled_at?.toISOString() ?? (status === 'expired' ? order.expires_at.toISOString() : null),
    refundReason: order.refund_reason,
    refundRequestedAt: order.refund_requested_at?.toISOString() ?? null,
    refundedAt: order.refunded_at?.toISOString() ?? null,
    refundDelayed: status === 'refund_pending' && jobs.refund?.status === 'dead',
    payments: payments.map((p) => ({
      at: p.created_at.toISOString(),
      outcome: p.outcome,
      bank: p.bank,
      failureReason: p.failure_reason,
      amountMinor: p.amount_minor,
    })),
    confirmationEmail: emailStatus(jobs.confirmation),
    refundEmail: emailStatus(jobs.refundEmail),
    timeline,
    availableActions: availableActions(status, jobs.confirmation),
    serverNow: order.server_now.toISOString(),
  };
}
