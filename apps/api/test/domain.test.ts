// Pure domain rules: no database needed.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { availabilityOf, sortForShelf, toProductDto, type ProductRow } from '../src/domain/catalog.js';
import { couponState } from '../src/domain/customers.js';
import { availableActions, emailStatus, mergeItems } from '../src/domain/orders.js';
import { roundHalfUp } from '../src/domain/pricing.js';
import { backoffMs, type Job } from '../src/jobs/queue.js';

const product = (overrides: Partial<ProductRow> = {}): ProductRow => ({
  id: 'p',
  name: 'Lamp',
  short_description: '',
  in_stock: 10,
  allow_selling_when_out_of_stock: false,
  category: 'electronics',
  price_gbp_minor: 5000,
  price_eur_minor: 6000,
  ...overrides,
});

describe('catalogue availability', () => {
  it.each([
    ['in stock', product({ in_stock: 4 }), 'GBP', 'in_stock'],
    ['low stock (≤ 3)', product({ in_stock: 3 }), 'GBP', 'low_stock'],
    ['sold out, no backorders', product({ in_stock: 0 }), 'GBP', 'out_of_stock'],
    [
      'out of stock but backorders allowed',
      product({ in_stock: 0, allow_selling_when_out_of_stock: true }),
      'GBP',
      'backorder',
    ],
    [
      'negative stock (already backordered)',
      product({ in_stock: -3, allow_selling_when_out_of_stock: true }),
      'GBP',
      'backorder',
    ],
    ['no price in this currency', product({ price_eur_minor: null }), 'EUR', 'not_sold_in_currency'],
    ['no price at all', product({ price_gbp_minor: null, price_eur_minor: null }), 'GBP', 'coming_soon'],
  ] as const)('%s → %s', (_label, p, currency, expected) => {
    expect(availabilityOf(p, currency)).toBe(expected);
  });

  it('caps the basket quantity by stock unless backorders are allowed', () => {
    expect(toProductDto(product({ in_stock: 2 }), 'GBP', 'GB')).toMatchObject({ maxQuantity: 2, stockLeft: 2 });
    expect(toProductDto(product({ in_stock: 50 }), 'GBP', 'GB')).toMatchObject({ maxQuantity: 50, stockLeft: null });
    expect(toProductDto(product({ in_stock: 500 }), 'GBP', 'GB').maxQuantity).toBe(99);
    expect(toProductDto(product({ in_stock: 0, allow_selling_when_out_of_stock: true }), 'GBP', 'GB').maxQuantity).toBe(
      99,
    );
    expect(toProductDto(product({ in_stock: 0 }), 'GBP', 'GB').maxQuantity).toBe(0);
    expect(toProductDto(product({ price_gbp_minor: null }), 'GBP', 'GB')).toMatchObject({
      maxQuantity: 0,
      price: null,
    });
  });

  it('puts unavailable products last, alphabetically, keeping catalogue order for the rest', () => {
    const dto = (name: string, p: Partial<ProductRow>) => toProductDto(product({ name, ...p }), 'GBP', 'GB');
    const sorted = sortForShelf([
      dto('Zebra lamp', { in_stock: 0 }),
      dto('Sofa', {}),
      dto('Bookcase', { price_gbp_minor: null }),
      dto('Armchair', {}),
      dto('Candle', { in_stock: 0 }),
    ]);
    expect(sorted.map((p) => p.name)).toEqual(['Sofa', 'Armchair', 'Bookcase', 'Candle', 'Zebra lamp']);
  });

  it('shows VAT-inclusive prices for the market', () => {
    expect(toProductDto(product({ price_eur_minor: 8536 }), 'EUR', 'IE').price).toEqual({
      netMinor: 8536,
      vatMinor: 1963,
      grossMinor: 10499,
    });
  });
});

describe('coupon state', () => {
  it('reports used before in-use before expired before usable', () => {
    expect(couponState({ expired: true, order_status: 'confirmed' })).toBe('used');
    expect(couponState({ expired: false, order_status: 'refunded' })).toBe('used'); // not returned on refund
    expect(couponState({ expired: false, order_status: 'pending' })).toBe('in_use');
    expect(couponState({ expired: false, order_status: 'cancelled' })).toBe('usable'); // freed by expiry
    expect(couponState({ expired: true, order_status: null })).toBe('expired');
    expect(couponState({ expired: false, order_status: null })).toBe('usable');
  });
});

describe('order input', () => {
  it('merges duplicate lines, keeping first-seen order', () => {
    expect(
      mergeItems([
        { productId: 'a', quantity: 2 },
        { productId: 'b', quantity: 1 },
        { productId: 'a', quantity: 3 },
      ]),
    ).toEqual([
      { productId: 'a', quantity: 5 },
      { productId: 'b', quantity: 1 },
    ]);
  });

  it('rejects more than 99 of one item after merging', () => {
    expect(() =>
      mergeItems([
        { productId: 'a', quantity: 60 },
        { productId: 'a', quantity: 40 },
      ]),
    ).toThrow(/At most 99/);
  });
});

describe('order actions and statuses', () => {
  const job = (status: Job['status'], extra: Partial<Job> = {}) =>
    ({ status, attempts: 1, last_error: null, completed_at: null, ...extra }) as Job;

  it('offers only the actions the state machine allows', () => {
    expect(availableActions('awaiting_payment', null)).toEqual(['pay']);
    expect(availableActions('failed', null)).toEqual(['pay']);
    expect(availableActions('paid', job('done'))).toEqual(['refund']);
    expect(availableActions('paid', job('dead'))).toEqual(['refund', 'resend_confirmation']);
    expect(availableActions('refund_pending', null)).toEqual([]);
    expect(availableActions('refunded', null)).toEqual([]);
    expect(availableActions('expired', null)).toEqual([]);
  });

  it('maps job state to a customer-facing email status without leaking provider errors', () => {
    expect(emailStatus(null).status).toBe('none');
    expect(emailStatus(job('queued', { attempts: 0 })).status).toBe('queued');
    expect(emailStatus(job('queued', { attempts: 2, last_error: 'SMTP 421' })).status).toBe('retrying');
    expect(emailStatus(job('done')).status).toBe('sent');
    const failed = emailStatus(job('dead', { attempts: 10, last_error: 'SMTP 421 secret detail' }));
    expect(failed.status).toBe('failed');
    expect(JSON.stringify(failed)).not.toContain('SMTP');
  });
});

describe('retry backoff', () => {
  it('grows exponentially with ±20% jitter and is capped at one hour', () => {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const expected = 1000 * 2 ** (attempt - 1);
      const delay = backoffMs(attempt, 1000);
      expect(delay).toBeGreaterThanOrEqual(expected * 0.8);
      expect(delay).toBeLessThanOrEqual(expected * 1.2);
    }
    expect(backoffMs(40, 30_000)).toBeLessThanOrEqual(3_600_000 * 1.2);
  });
});

describe('rounding guard', () => {
  it('refuses negative amounts rather than rounding them wrongly', () => {
    expect(() => roundHalfUp(-1, 10)).toThrow(RangeError);
  });
});

describe('configuration', () => {
  it('refuses to start with time limits that don’t nest', () => {
    expect(() => loadConfig({})).not.toThrow();
    expect(() => loadConfig({ JOB_TIMEOUT_MS: '90000' })).toThrow(/JOB_TIMEOUT_MS must be lower than JOB_LEASE_MS/);
    expect(() => loadConfig({ DB_STATEMENT_TIMEOUT_MS: '25000' })).toThrow(/lower than SHUTDOWN_DRAIN_MS/);
    expect(() => loadConfig({ SHUTDOWN_DELAY_MS: '30000' })).toThrow(/lower than STOP_GRACE_MS/);
  });
});
