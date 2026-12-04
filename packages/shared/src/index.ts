/**
 * Types and constants shared by the API and the web app.
 * Zero runtime dependencies: the API validates with Zod, the web app only needs the shapes.
 */

export const COUNTRIES = ['GB', 'IE'] as const;
export type Country = (typeof COUNTRIES)[number];

export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const CATEGORIES = ['furniture', 'electronics'] as const;
export type Category = (typeof CATEGORIES)[number];

export const ORDER_STATUSES = ['pending', 'confirmed', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'awaiting_payment',
  'failed',
  'paid',
  'expired',
  'refund_pending',
  'refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Order-history tabs. Each maps to a set of effective payment statuses. */
export const ORDER_FILTERS = ['awaiting_payment', 'paid', 'refunded', 'cancelled'] as const;
export type OrderFilter = (typeof ORDER_FILTERS)[number];

export const REFUND_REASONS = [
  'changed_mind',
  'damaged_or_faulty',
  'not_as_described',
  'late_delivery',
  'ordered_by_mistake',
  'other',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const REFUND_REASON_LABELS: Record<RefundReason, string> = {
  changed_mind: 'Changed my mind',
  damaged_or_faulty: 'Arrived damaged or faulty',
  not_as_described: 'Not as described',
  late_delivery: 'Delivery took too long',
  ordered_by_mistake: 'Ordered by mistake',
  other: 'Other',
};

/** Pay-by-bank (Open Banking) failure reasons, simulated. */
export const PAYMENT_FAILURE_REASONS = [
  'cancelled_by_customer',
  'rejected_by_bank',
  'insufficient_funds',
  'authorisation_timed_out',
] as const;
export type PaymentFailureReason = (typeof PAYMENT_FAILURE_REASONS)[number];

export const PAYMENT_FAILURE_LABELS: Record<PaymentFailureReason, string> = {
  cancelled_by_customer: 'Cancelled in banking app',
  rejected_by_bank: 'Rejected by bank',
  insufficient_funds: 'Insufficient funds',
  authorisation_timed_out: 'Authorisation timed out',
};

export const BANKS = [
  'AIB',
  'Bank of Ireland',
  'Barclays',
  'First Direct',
  'HSBC',
  'Lloyds',
  'Monzo',
  'NatWest',
  'Nationwide',
  'Permanent TSB',
  'Revolut',
  'Santander',
  'Starling',
] as const;

export type Availability =
  'in_stock' | 'low_stock' | 'backorder' | 'out_of_stock' | 'not_sold_in_currency' | 'coming_soon';

export type OrderAction = 'pay' | 'refund' | 'resend_confirmation';

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface UnitPriceDto {
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
}

export interface ProductDto {
  id: string;
  name: string;
  shortDescription: string;
  category: Category | null;
  availability: Availability;
  /** Most units that can be put in a basket right now (0 when it can't be bought). */
  maxQuantity: number;
  /** Units left, only disclosed when stock is low. */
  stockLeft: number | null;
  price: UnitPriceDto | null;
}

export interface CatalogueDto {
  currency: Currency;
  country: Country;
  vatRateBps: number;
  products: ProductDto[];
}

export type CouponState = 'usable' | 'expired' | 'used' | 'in_use';

export interface CouponDto {
  code: string;
  discountPercentage: number;
  category: Category | null;
  state: CouponState;
  /** Order that used or reserved the coupon. */
  orderNumber: number | null;
}

export interface MeDto {
  id: string;
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  vatRateBps: number;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  coupons: CouponDto[];
}

export interface DemoAccountDto {
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  note: string;
}

export interface BreakdownLineDto {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
  netMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface BreakdownDto {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  coupon: { code: string; discountPercentage: number; category: Category | null } | null;
  lines: BreakdownLineDto[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface OrderSummaryDto {
  id: string;
  number: number;
  createdAt: string;
  expiresAt: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  totalMinor: number;
  itemCount: number;
  itemNames: string[];
}

export interface OrderListDto {
  orders: OrderSummaryDto[];
  nextCursor: number | null;
}

export type TimelineTone = 'success' | 'error' | 'info' | 'warning' | 'pending';

export interface TimelineEventDto {
  at: string;
  title: string;
  detail: string | null;
  tone: TimelineTone;
}

export type EmailDeliveryStatus = 'none' | 'queued' | 'retrying' | 'sent' | 'failed';

export interface EmailStatusDto {
  status: EmailDeliveryStatus;
  attempts: number;
  sentAt: string | null;
}

export interface SessionDto {
  customer: MeDto | null;
}

export interface PaymentAttemptDto {
  at: string;
  outcome: 'succeeded' | 'failed';
  bank: string | null;
  failureReason: PaymentFailureReason | null;
  amountMinor: number;
}

export interface OrderDetailDto extends BreakdownDto {
  id: string;
  number: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  createdAt: string;
  expiresAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  refundReason: RefundReason | null;
  refundRequestedAt: string | null;
  refundedAt: string | null;
  /** True when the refund job has given up and needs ops attention. */
  refundDelayed: boolean;
  payments: PaymentAttemptDto[];
  confirmationEmail: EmailStatusDto;
  refundEmail: EmailStatusDto;
  timeline: TimelineEventDto[];
  availableActions: OrderAction[];
  /** Server clock, so countdowns don't depend on the browser's clock. */
  serverNow: string;
}

/** RFC 7807 problem details, with a stable machine-readable code. */
export interface ProblemDto {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  [extra: string]: unknown;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const moneyFormatters = new Map<Currency, Intl.NumberFormat>();

export function formatMoney(minor: number, currency: Currency): string {
  let fmt = moneyFormatters.get(currency);
  if (!fmt) {
    fmt = new Intl.NumberFormat(currency === 'GBP' ? 'en-GB' : 'en-IE', { style: 'currency', currency });
    moneyFormatters.set(currency, fmt);
  }
  return fmt.format(minor / 100);
}

export function formatPercent(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

export const COUNTRY_NAMES: Record<Country, string> = { GB: 'United Kingdom', IE: 'Ireland' };

export const CATEGORY_LABELS: Record<Category, string> = { furniture: 'Furniture', electronics: 'Electronics' };
