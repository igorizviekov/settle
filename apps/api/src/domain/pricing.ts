import type { BreakdownDto, Category, Country, Currency, UnitPriceDto } from '@settle/shared';

/** Standard VAT rates in basis points. Snapshotted onto every order. */
export const VAT_BPS: Record<Country, number> = { GB: 2000, IE: 2300 };

/** Half-up rounding of num/den for non-negative integers, without floating point. */
export function roundHalfUp(num: number, den: number): number {
  if (num < 0 || den <= 0) throw new RangeError('roundHalfUp expects num >= 0 and den > 0');
  return Math.floor((num * 2 + den) / (2 * den));
}

export function applyBps(amountMinor: number, bps: number): number {
  return roundHalfUp(amountMinor * bps, 10_000);
}

export interface PricingLine {
  productId: string;
  productName: string;
  category: Category | null;
  unitPriceMinor: number;
  quantity: number;
}

export interface PricingCoupon {
  code: string;
  discountBps: number;
  category: Category | null;
}

export interface PricingInput {
  currency: Currency;
  deliveryCountry: Country;
  lines: PricingLine[];
  coupon: PricingCoupon | null;
}

export function couponAppliesTo(coupon: PricingCoupon, category: Category | null): boolean {
  return coupon.category === null || coupon.category === category;
}

/**
 * The single source of pricing truth, used by the catalogue, quotes, order creation and the seed loader.
 * Per line: net = unit × qty → discount = round(net × pct) → taxable = net − discount → vat = round(taxable × rate).
 * Order totals are the sums of the lines, so lines always add up to the total shown.
 */
export function priceOrder(input: PricingInput): BreakdownDto {
  const vatRateBps = VAT_BPS[input.deliveryCountry];
  const { coupon } = input;

  const lines = input.lines.map((line) => {
    const netMinor = line.unitPriceMinor * line.quantity;
    const discountMinor = coupon && couponAppliesTo(coupon, line.category) ? applyBps(netMinor, coupon.discountBps) : 0;
    const taxable = netMinor - discountMinor;
    const vatMinor = applyBps(taxable, vatRateBps);
    return { ...line, netMinor, discountMinor, vatMinor, totalMinor: taxable + vatMinor };
  });

  const sum = (key: 'netMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') =>
    lines.reduce((acc, l) => acc + l[key], 0);

  return {
    currency: input.currency,
    deliveryCountry: input.deliveryCountry,
    vatRateBps,
    coupon: coupon
      ? { code: coupon.code, discountPercentage: coupon.discountBps / 100, category: coupon.category }
      : null,
    lines,
    subtotalMinor: sum('netMinor'),
    discountMinor: sum('discountMinor'),
    vatMinor: sum('vatMinor'),
    totalMinor: sum('totalMinor'),
  };
}

/** VAT-inclusive display price for one unit in a market. */
export function unitPrice(netMinor: number, country: Country): UnitPriceDto {
  const vatMinor = applyBps(netMinor, VAT_BPS[country]);
  return { netMinor, vatMinor, grossMinor: netMinor + vatMinor };
}
