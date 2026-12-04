import { describe, expect, it } from 'vitest';
import { applyBps, priceOrder, roundHalfUp, unitPrice, type PricingLine } from '../src/domain/pricing.js';

const monitor: PricingLine = {
  productId: 'm',
  productName: 'Monitor',
  category: 'electronics',
  unitPriceMinor: 31583,
  quantity: 1,
};
const sofa: PricingLine = {
  productId: 's',
  productName: 'Sofa',
  category: 'furniture',
  unitPriceMinor: 95750,
  quantity: 1,
};
const throwBlanket: PricingLine = {
  productId: 't',
  productName: 'Throw',
  category: null,
  unitPriceMinor: 5750,
  quantity: 2,
};

describe('roundHalfUp', () => {
  it('rounds halves up and everything else to nearest', () => {
    expect(roundHalfUp(5, 10)).toBe(1); // 0.5 → 1
    expect(roundHalfUp(4, 10)).toBe(0); // 0.4 → 0
    expect(roundHalfUp(15, 10)).toBe(2); // 1.5 → 2
    expect(roundHalfUp(14_999, 10_000)).toBe(1);
  });
  it('applies basis points without floating-point drift', () => {
    expect(applyBps(1050, 2000)).toBe(210); // 20% of £10.50
    expect(applyBps(1, 5000)).toBe(1); // 0.5p rounds up
    expect(applyBps(3, 1250)).toBe(0); // 12.5% of 3p = 0.375p
    expect(applyBps(4, 1250)).toBe(1); // 0.5p rounds up
  });
});

describe('priceOrder', () => {
  it('charges 20% VAT for GB delivery and sums lines', () => {
    const b = priceOrder({ currency: 'GBP', deliveryCountry: 'GB', coupon: null, lines: [monitor, throwBlanket] });
    expect(b.vatRateBps).toBe(2000);
    expect(b.subtotalMinor).toBe(31583 + 11500);
    expect(b.lines[0]!.vatMinor).toBe(6317); // 31583 × 0.2 = 6316.6
    expect(b.lines[1]!.vatMinor).toBe(2300);
    expect(b.vatMinor).toBe(6317 + 2300);
    expect(b.totalMinor).toBe(b.subtotalMinor + b.vatMinor);
  });

  it('charges 23% VAT for IE delivery, whatever the currency (mixed pair)', () => {
    const b = priceOrder({ currency: 'GBP', deliveryCountry: 'IE', coupon: null, lines: [sofa] });
    expect(b.vatRateBps).toBe(2300);
    expect(b.vatMinor).toBe(22023); // 95750 × 0.23 = 22022.5 → half up
    expect(b.currency).toBe('GBP');
  });

  it('applies a category coupon to matching lines only, before VAT', () => {
    const b = priceOrder({
      currency: 'GBP',
      deliveryCountry: 'GB',
      coupon: { code: 'TECH15', discountBps: 1500, category: 'electronics' },
      lines: [monitor, sofa],
    });
    expect(b.lines[0]!.discountMinor).toBe(4737); // 31583 × 0.15 = 4737.45
    expect(b.lines[1]!.discountMinor).toBe(0);
    expect(b.lines[0]!.vatMinor).toBe(applyBps(31583 - 4737, 2000));
    expect(b.discountMinor).toBe(4737);
    expect(b.coupon).toEqual({ code: 'TECH15', discountPercentage: 15, category: 'electronics' });
  });

  it('applies a catalogue-wide coupon (category null) to every line, including uncategorised ones', () => {
    const b = priceOrder({
      currency: 'EUR',
      deliveryCountry: 'IE',
      coupon: { code: 'LOYALTY12', discountBps: 1250, category: null },
      lines: [sofa, throwBlanket],
    });
    expect(b.lines.map((l) => l.discountMinor)).toEqual([applyBps(95750, 1250), applyBps(11500, 1250)]);
    expect(b.coupon?.discountPercentage).toBe(12.5);
  });

  it('handles a 100% coupon: nothing to pay, VAT on zero', () => {
    const b = priceOrder({
      currency: 'GBP',
      deliveryCountry: 'GB',
      coupon: { code: 'FREE', discountBps: 10_000, category: null },
      lines: [monitor],
    });
    expect(b.totalMinor).toBe(0);
    expect(b.vatMinor).toBe(0);
  });

  it('keeps every line consistent: total = net − discount + vat', () => {
    const b = priceOrder({
      currency: 'GBP',
      deliveryCountry: 'GB',
      coupon: { code: 'X', discountBps: 1250, category: 'furniture' },
      lines: [monitor, sofa, throwBlanket],
    });
    for (const l of b.lines) expect(l.totalMinor).toBe(l.netMinor - l.discountMinor + l.vatMinor);
    expect(b.totalMinor).toBe(b.lines.reduce((s, l) => s + l.totalMinor, 0));
  });
});

describe('unitPrice', () => {
  it('round-trips the seed shelf prices', () => {
    expect(unitPrice(7499, 'GB').grossMinor).toBe(8999); // £89.99
    expect(unitPrice(8536, 'IE').grossMinor).toBe(10499); // €104.99
  });
});
