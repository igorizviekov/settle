#!/usr/bin/env node
/**
 * Deterministic seed-data generator.
 *
 *   node seed/generate.mjs
 *
 * Writes customers.json and products.json in the "existing system" shapes from
 * the brief, plus orders.json: an order history used to pre-populate the
 * Orders module. Customers' completed/abandoned counters are derived from that
 * history so the data set is internally consistent.
 *
 * orders.json deliberately holds no money amounts: the seed loader prices each
 * order with the application's own priceOrder(), so pricing logic lives in one place.
 *
 * Same RNG seed → byte-identical output.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-03T09:00:00Z');
const HISTORY_FROM = Date.parse('2026-05-01T00:00:00Z');
const HISTORY_TO = Date.parse('2026-12-02T21:00:00Z');
const ORDER_TTL_MS = 10 * 60 * 1000;
const VAT_BPS = { GB: 2000, IE: 2300 };
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261203);
const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const chance = (p) => rand() < p;
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const prefixedId = (prefix) => `${prefix}_${Array.from({ length: 14 }, () => B62[Math.floor(rand() * 62)]).join('')}`;
const uuid = () => {
  const h = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16));
  h[12] = '4';
  h[16] = (8 + Math.floor(rand() * 4)).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};
function weightedPick(items, weightOf) {
  const total = items.reduce((sum, it) => sum + weightOf(it), 0);
  let r = rand() * total;
  for (const it of items) {
    r -= weightOf(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}
const iso = (ms) => new Date(ms).toISOString();

/** Half-up rounding of num/den for non-negative integers. */
const roundHalfUp = (num, den) => Math.floor((num * 2 + den) / (2 * den));

/**
 * Catalogue prices are authored as VAT-inclusive shelf prices (what a shopper sees),
 * then stored ex-VAT as the existing system requires. Pick the net amount that
 * round-trips to the exact shelf price at the market's standard rate.
 */
function netFromGross(gross, vatBps) {
  const grossMinor = Math.round(gross * 100);
  const base = Math.round((grossMinor * 10000) / (10000 + vatBps));
  for (const net of [base, base - 1, base + 1]) {
    if (net + roundHalfUp(net * vatBps, 10000) === grossMinor) return net;
  }
  return base;
}

// ---------------------------------------------------------------------------
// Catalogue: a home & workspace retailer selling into the UK and Ireland.
// Prices are VAT-inclusive shelf prices: GBP at 20%, EUR at 23%.
// ---------------------------------------------------------------------------
const P = (name, shortDescription, category, gbp, eur, inStock, allowSellingWhenOutOfStock = false) => ({
  name,
  shortDescription,
  category,
  gbp,
  eur,
  inStock,
  allowSellingWhenOutOfStock,
});

const CATALOGUE = [
  // Furniture
  P(
    'Oslo 3-Seater Sofa, Oatmeal Bouclé',
    'Deep-seated three-seater in textured bouclé with a kiln-dried hardwood frame and feather-wrapped cushions.',
    'furniture',
    1149,
    1349,
    3,
  ),
  P(
    'Hale Modular Corner Sofa, Charcoal',
    'Made-to-order modular corner sofa in a stain-resistant performance weave. Ships in 8–10 weeks.',
    'furniture',
    1899,
    2195,
    0,
    true,
  ),
  P(
    'Arden Solid Oak Dining Table, 180cm',
    'FSC-certified solid oak table with a hard-wax oil finish. Seats six.',
    'furniture',
    899,
    1045,
    6,
  ),
  P(
    'Arden Oak Dining Chairs, Set of 2',
    'Solid oak frames with hand-woven paper-cord seats. Sold as a pair.',
    'furniture',
    279,
    329,
    14,
  ),
  P(
    'Linnea Height-Adjustable Standing Desk, 140cm',
    'Dual-motor sit-stand desk with four memory presets and anti-collision sensing.',
    'furniture',
    449,
    519,
    22,
  ),
  P(
    'Ergon Mesh Office Chair',
    'Breathable mesh task chair with adjustable lumbar support and 4D armrests.',
    'furniture',
    329,
    379,
    9,
  ),
  P(
    'Pella Walnut Bedside Table',
    'Compact walnut-veneer bedside table with a soft-close drawer.',
    'furniture',
    149,
    175,
    2,
  ),
  P(
    'Kestrel King Size Bed Frame, Ash',
    'Solid ash platform bed with a sprung slatted base. Made to order, ships in 6 weeks.',
    'furniture',
    749,
    869,
    0,
    true,
  ),
  P(
    'Fenwick 5-Shelf Bookcase, White',
    'Tall bookcase with adjustable shelves and a wall-fixing kit included.',
    'furniture',
    189,
    219,
    0,
  ),
  P(
    'Marlow Velvet Armchair, Forest Green',
    'Curved-back armchair in cotton velvet on solid beech legs.',
    'furniture',
    499,
    579,
    7,
  ),
  P(
    'Sable Round Coffee Table, Smoked Oak',
    'Ø90cm smoked-oak coffee table with a lower display shelf.',
    'furniture',
    259,
    299,
    11,
  ),
  P(
    'Rowan Entryway Bench with Storage',
    'Slim hallway bench with a lift-up seat and shoe storage beneath.',
    'furniture',
    169,
    195,
    5,
  ),
  P(
    'Tate Mid-Century Sideboard',
    'Teak-effect sideboard with tambour doors. Ships from our UK warehouse only.',
    'furniture',
    549,
    null,
    3,
  ),
  P(
    'Linnea Desk Shelf Add-on',
    'Clamp-on monitor shelf designed for Linnea desks. Coming soon.',
    'furniture',
    null,
    null,
    0,
  ),

  // Electronics
  P(
    'Lumen 27" 4K USB-C Monitor',
    'IPS 4K display with 90W USB-C power delivery and a height-adjustable stand.',
    'electronics',
    379,
    439,
    18,
  ),
  P(
    'Lumen 34" Ultrawide Curved Monitor',
    '3440×1440 144Hz curved display. Pre-order: ships within 3 weeks.',
    'electronics',
    649,
    749,
    0,
    true,
  ),
  P(
    'Aria Noise-Cancelling Wireless Headphones',
    'Over-ear headphones with adaptive noise cancelling and 40-hour battery life.',
    'electronics',
    249,
    289,
    40,
  ),
  P(
    'Aria Buds Pro Wireless Earbuds',
    'True wireless earbuds with noise cancelling, a wireless charging case and IPX4 rating.',
    'electronics',
    179,
    209,
    1,
  ),
  P(
    'Pulse Portable Bluetooth Speaker',
    'Waterproof IP67 speaker with 20-hour playback and stereo pairing.',
    'electronics',
    89.99,
    104.99,
    55,
  ),
  P(
    'Halo Smart LED Desk Lamp',
    'Dimmable desk lamp with adjustable colour temperature and a Qi charging base.',
    'electronics',
    64.99,
    74.99,
    31,
  ),
  P(
    'Keyed Mechanical Keyboard, Tactile',
    'Hot-swappable 75% keyboard with tactile switches and USB-C.',
    'electronics',
    129,
    149,
    0,
  ),
  P(
    'Glide Wireless Ergonomic Mouse',
    'Sculpted wireless mouse with silent clicks and three-device switching.',
    'electronics',
    59.99,
    69.99,
    64,
  ),
  P(
    'Clarity 4K Webcam with Ring Light',
    '4K webcam with auto-framing, dual microphones and a built-in ring light.',
    'electronics',
    119,
    139,
    12,
  ),
  P(
    'Vista Freeview Play 4K Recorder, 1TB',
    'Twin-tuner Freeview Play recorder with 1TB storage. UK broadcasts only.',
    'electronics',
    249,
    null,
    8,
  ),
  P(
    'Vista Saorview HD Receiver',
    'Saorview-approved HD receiver with HDMI output and USB recording. Ireland only.',
    'electronics',
    null,
    69.99,
    15,
  ),
  P(
    'Mesh Wi-Fi 6 System, 3-Pack',
    'Whole-home Wi-Fi 6 mesh covering up to 500m². Back-ordered: ships in 2 weeks.',
    'electronics',
    229,
    265,
    0,
    true,
  ),
  P(
    'Volt 65W GaN USB-C Charger',
    'Compact two-port GaN charger for laptops, tablets and phones.',
    'electronics',
    38.99,
    46.99,
    120,
  ),
  P(
    'Dock Pro Thunderbolt 4 Hub',
    '11-in-1 Thunderbolt 4 dock with dual 4K output and 96W charging.',
    'electronics',
    199,
    229,
    4,
  ),

  // Uncategorised (no coupon category applies except catalogue-wide coupons)
  P('Wool Bouclé Throw, Ivory', 'Soft wool-blend bouclé throw, 130×170cm.', null, 69, 79, 26),
  P('Linen Cushion Cover, Sage, 45×45cm', 'Stonewashed European linen with a concealed zip.', null, 18.5, 21.5, 80),
  P(
    'Speckled Ceramic Plant Pots, Set of 3',
    'Hand-glazed stoneware pots with drainage holes and matching saucers.',
    null,
    34,
    39,
    19,
  ),
  P(
    'A5 Dotted Notebook, Recycled Paper',
    '192-page lay-flat notebook on 100gsm recycled paper.',
    null,
    8.99,
    10.49,
    200,
  ),
  P(
    'Soy Wax Candle, Fig & Cedar',
    'Hand-poured 220g soy candle with a cotton wick. Around 45 hours burn time.',
    null,
    22,
    24.99,
    0,
  ),
  P(
    'Desk Cable Management Kit',
    'Under-desk cable tray with reusable ties and adhesive clips.',
    null,
    19.99,
    22.99,
    45,
  ),
  P('Jute Rug, Natural, 160×230cm', 'Hand-woven jute rug with a non-slip cotton backing.', null, 129, 149, 6),
];

// ---------------------------------------------------------------------------
// Customers. Emails use RFC 2606 reserved domains so no real inbox can be hit.
// `persona` and `force` drive the order-history generator only; they are not output.
// ---------------------------------------------------------------------------
const C = (code, discountPercentage, category = null, expired = false) => ({
  code,
  expired,
  discountPercentage,
  category,
});

const PERSONAS = {
  loyal: { orders: [5, 8], paid: 0.82, refunded: 0.06 },
  regular: { orders: [2, 4], paid: 0.68, refunded: 0.1 },
  browser: { orders: [3, 5], paid: 0.3, refunded: 0 },
  oneOff: { orders: [1, 1], paid: 1, refunded: 0 },
  new: { orders: [0, 0], paid: 0, refunded: 0 },
};

const CUSTOMERS = [
  // United Kingdom, GBP
  {
    name: 'Oliver Bennett',
    email: 'oliver.bennett@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'loyal',
    coupons: [C('WELCOME10', 10, null, true), C('HOMEOFFICE15', 15, 'electronics'), C('THANKYOU5', 5)],
  },
  {
    name: 'Amelia Clarke',
    email: 'amelia.clarke@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'regular',
    coupons: [C('SOFA25', 25, 'furniture'), C('WELCOME10', 10, null, true)],
  },
  {
    name: 'Priya Shah',
    email: 'priya.shah@example.net',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'loyal',
    coupons: [C('LOYALTY12', 12.5), C('TECH20', 20, 'electronics', true), C('BFRIDAY30', 30, null, true)],
  },
  {
    name: 'Mohammed Khan',
    email: 'm.khan@example.org',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'browser',
    coupons: [C('COMEBACK10', 10)],
  },
  {
    name: 'Charlotte Hughes',
    email: 'charlotte.hughes@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'regular',
    coupons: [],
  },
  {
    name: 'George Thompson',
    email: 'george.thompson@example.net',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'oneOff',
    coupons: [C('WELCOME10', 10)],
  },
  {
    name: 'Isla Robertson',
    email: 'isla.robertson@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'regular',
    coupons: [C('NEWHOME10', 10, 'furniture')],
  },
  {
    name: 'Rhys Morgan',
    email: 'rhys.morgan@example.org',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'browser',
    coupons: [C('COMEBACK15', 15), C('WELCOME10', 10, null, true)],
  },
  {
    name: 'Hannah Price',
    email: 'hannah.price@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'loyal',
    coupons: [C('VIP20', 20), C('DESK25', 25, 'furniture', true)],
  },
  {
    name: 'Arjun Mehta',
    email: 'arjun.mehta@example.net',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'new',
    coupons: [C('WELCOME10', 10)],
  },
  {
    name: 'Grace Mitchell',
    email: 'grace.mitchell@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'regular',
    coupons: [C('TECH15', 15, 'electronics')],
  },
  {
    name: 'Daniel Evans',
    email: 'daniel.evans@example.org',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'oneOff',
    coupons: [],
  },
  {
    name: 'Lucy Barker',
    email: 'lucy.barker@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    persona: 'regular',
    // A damaged delivery, refunded, followed by a goodwill coupon.
    force: ['refunded'],
    refundReason: 'damaged_or_faulty',
    coupons: [C('SORRY10', 10)],
  },
  // United Kingdom delivery, account billed in EUR (mixed pair)
  {
    name: 'Lukas Weber',
    email: 'lukas.weber@example.net',
    deliveryCountry: 'GB',
    orderCurrency: 'EUR',
    persona: 'regular',
    coupons: [C('WELCOME10', 10)],
  },

  // Ireland, EUR
  {
    name: 'Aoife Byrne',
    email: 'aoife.byrne@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'loyal',
    coupons: [C('LOYALTY12', 12.5), C('SAMHAIN20', 20, null, true), C('NEWHOME10', 10, 'furniture')],
  },
  {
    name: 'Ciarán Murphy',
    email: 'ciaran.murphy@example.net',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'regular',
    coupons: [C('TECH15', 15, 'electronics')],
  },
  {
    name: 'Siobhán Kelly',
    email: 'siobhan.kelly@example.org',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'browser',
    coupons: [C('COMEBACK10', 10)],
  },
  {
    name: 'Conor Doyle',
    email: 'conor.doyle@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'oneOff',
    coupons: [],
  },
  {
    name: "Niamh O'Sullivan",
    email: 'niamh.osullivan@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'loyal',
    coupons: [C('VIP20', 20), C('SOFA25', 25, 'furniture')],
  },
  {
    name: 'Seán Kavanagh',
    email: 'sean.kavanagh@example.net',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'new',
    coupons: [C('WELCOME10', 10)],
  },
  {
    name: 'Róisín Walsh',
    email: 'roisin.walsh@example.org',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'regular',
    coupons: [C('HOMEOFFICE15', 15, 'electronics'), C('WELCOME10', 10, null, true)],
  },
  {
    name: 'Darragh Fitzgerald',
    email: 'darragh.fitzgerald@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'browser',
    coupons: [],
  },
  {
    name: 'Orla McCarthy',
    email: 'orla.mccarthy@example.net',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'regular',
    coupons: [C('NEWHOME10', 10, 'furniture'), C('BFRIDAY30', 30, null, true)],
  },
  {
    name: 'Eoin Lynch',
    email: 'eoin.lynch@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'oneOff',
    coupons: [C('WELCOME10', 10, null, true)],
  },
  // Ireland delivery, account billed in GBP (mixed pair)
  {
    name: 'Declan Quinn',
    email: 'declan.quinn@example.org',
    deliveryCountry: 'IE',
    orderCurrency: 'GBP',
    persona: 'regular',
    coupons: [C('TECH20', 20, 'electronics')],
  },
  {
    name: 'Saoirse Ryan',
    email: 'saoirse.ryan@example.net',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    persona: 'new',
    coupons: [],
  },
];

// ---------------------------------------------------------------------------
// Build products
// ---------------------------------------------------------------------------
const products = CATALOGUE.map((p) => {
  const priceList = {};
  if (p.gbp != null) priceList.gbpMinor = netFromGross(p.gbp, VAT_BPS.GB);
  if (p.eur != null) priceList.eurMinor = netFromGross(p.eur, VAT_BPS.IE);
  return {
    id: prefixedId('prd'),
    name: p.name,
    shortDescription: p.shortDescription,
    inStock: p.inStock,
    allowSellingWhenOutOfStock: p.allowSellingWhenOutOfStock,
    category: p.category,
    priceList,
    _shelfGbp: p.gbp,
  };
});

const customers = CUSTOMERS.map((c) => ({ id: prefixedId('cus'), ...c }));

// ---------------------------------------------------------------------------
// Order history
// ---------------------------------------------------------------------------
// Pay-by-bank (Open Banking) failure reasons, matching the payment API. Same count as
// before, so the RNG sequence and the rest of the history are unchanged.
const FAILURE_REASONS = ['cancelled_by_customer', 'rejected_by_bank', 'insufficient_funds', 'authorisation_timed_out'];
// Refund reasons the API accepts, weighted roughly as retail returns data skews.
// Drawn from a separate RNG so adding them did not reshuffle the rest of the history.
const REFUND_REASONS = {
  changed_mind: 35,
  damaged_or_faulty: 20,
  ordered_by_mistake: 15,
  not_as_described: 15,
  late_delivery: 10,
  other: 5,
};
const reasonRand = mulberry32(7);
function pickRefundReason() {
  const total = Object.values(REFUND_REASONS).reduce((a, b) => a + b, 0);
  let r = reasonRand() * total;
  for (const [reason, weight] of Object.entries(REFUND_REASONS)) {
    if ((r -= weight) <= 0) return reason;
  }
  return 'other';
}
const priceKey = (currency) => (currency === 'GBP' ? 'gbpMinor' : 'eurMinor');

function randomLines(currency) {
  const available = products.filter((p) => p.priceList[priceKey(currency)] != null);
  const lineCount = weightedPick([1, 2, 3, 4], (n) => ({ 1: 45, 2: 30, 3: 18, 4: 7 })[n]);
  const chosen = new Map();
  while (chosen.size < lineCount) {
    // Cheaper items sell more often.
    const p = weightedPick(available, (x) => 1 / Math.sqrt(x._shelfGbp ?? 60));
    if (chosen.has(p.id)) continue;
    const shelf = p._shelfGbp ?? 60;
    const quantity = shelf < 25 ? int(1, 4) : shelf < 100 ? int(1, 2) : p.name.includes('Chairs') ? int(1, 3) : 1;
    chosen.set(p.id, { productId: p.id, quantity });
  }
  return [...chosen.values()];
}

function couponMatches(coupon, lines) {
  if (coupon.category === null) return true;
  return lines.some((l) => products.find((p) => p.id === l.productId).category === coupon.category);
}

function paymentAttempts(createdAt, outcome) {
  const failures =
    outcome === 'expired'
      ? weightedPick([0, 1, 2], (n) => [60, 30, 10][n])
      : weightedPick([0, 1, 2], (n) => [80, 15, 5][n]);
  const attempts = [];
  let t = createdAt + int(40, 150) * 1000;
  for (let i = 0; i < failures; i++) {
    attempts.push({ outcome: 'failed', failureReason: pick(FAILURE_REASONS), at: iso(t) });
    t += int(30, 120) * 1000;
  }
  if (outcome !== 'expired') attempts.push({ outcome: 'succeeded', at: iso(t) });
  return attempts;
}

const orders = [];
for (const customer of customers) {
  const persona = PERSONAS[customer.persona];
  const count = int(persona.orders[0], persona.orders[1]);
  const createdTimes = Array.from({ length: count }, () => {
    const day = HISTORY_FROM + Math.floor(rand() * ((HISTORY_TO - HISTORY_FROM) / DAY)) * DAY;
    return day + int(7 * 60, 22 * 60) * MIN + int(0, 59) * 1000; // daytime UTC
  }).sort((a, b) => a - b);

  const forced = [...(customer.force ?? [])];
  const consumedCoupons = new Set(); // single-use: consumed by a paid/refunded order

  createdTimes.forEach((createdAt, i) => {
    let outcome =
      forced.length && i >= createdTimes.length - forced.length
        ? forced.shift()
        : weightedPick(['paid', 'refunded', 'expired'], (o) =>
            o === 'paid' ? persona.paid : o === 'refunded' ? persona.refunded : 1 - persona.paid - persona.refunded,
          );
    // A refund needs at least a day between payment and request.
    if (outcome === 'refunded' && createdAt > NOW - 2 * DAY) outcome = 'paid';

    const items = randomLines(customer.orderCurrency);

    // Paid orders historically consumed coupons that are now flagged expired;
    // abandoned orders may carry any coupon (the reservation was released on expiry).
    const candidates = customer.coupons.filter(
      (c) => !consumedCoupons.has(c.code) && couponMatches(c, items) && (outcome === 'expired' ? true : c.expired),
    );
    const applyChance = outcome === 'expired' ? 0.35 : 0.6;
    const coupon = candidates.length && chance(applyChance) ? pick(candidates) : null;
    if (coupon && outcome !== 'expired') consumedCoupons.add(coupon.code);

    const attempts = paymentAttempts(createdAt, outcome);
    const order = {
      id: uuid(),
      number: 0,
      customerId: customer.id,
      createdAt: iso(createdAt),
      items,
      couponCode: coupon?.code ?? null,
      outcome,
      paymentAttempts: attempts,
    };
    if (outcome === 'refunded') {
      const paidAt = Date.parse(attempts.at(-1).at);
      const requestedAt = Math.min(paidAt + int(1, 21) * DAY + int(0, 600) * MIN, NOW - DAY);
      order.refund = {
        reason: customer.refundReason ?? pickRefundReason(),
        requestedAt: iso(requestedAt),
        completedAt: iso(requestedAt + int(2, 40) * MIN),
      };
    }
    orders.push(order);
  });
}

orders.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
orders.forEach((o, i) => {
  o.number = 100001 + i;
});

// Derive the existing-system counters from the history.
for (const c of customers) {
  const mine = orders.filter((o) => o.customerId === c.id);
  c.completedOrdersCount = mine.filter((o) => o.outcome !== 'expired').length;
  c.abandonedOrdersCount = mine.filter((o) => o.outcome === 'expired').length;
}

// ---------------------------------------------------------------------------
// Validation: fail loudly rather than emit inconsistent data
// ---------------------------------------------------------------------------
const errors = [];
const assert = (cond, msg) => {
  if (!cond) errors.push(msg);
};

const emails = new Set();
for (const c of customers) {
  assert(!emails.has(c.email.toLowerCase()), `duplicate email ${c.email}`);
  emails.add(c.email.toLowerCase());
  assert(['GB', 'IE'].includes(c.deliveryCountry), `bad country ${c.email}`);
  assert(['GBP', 'EUR'].includes(c.orderCurrency), `bad currency ${c.email}`);
  const codes = c.coupons.map((x) => x.code.toLowerCase());
  assert(new Set(codes).size === codes.length, `duplicate coupon code for ${c.email}`);
  for (const k of c.coupons) assert(k.discountPercentage > 0 && k.discountPercentage <= 100, `bad pct ${k.code}`);
}
for (const p of products) {
  for (const v of Object.values(p.priceList)) assert(Number.isInteger(v) && v > 0, `bad price ${p.name}`);
  assert(Number.isInteger(p.inStock) && p.inStock >= 0, `bad stock ${p.name}`);
}
// Every shelf price must survive the ex-VAT round trip, so the catalogue shows e.g. €1,045.00, not €1,049.01.
for (const def of CATALOGUE) {
  const p = products.find((x) => x.name === def.name);
  for (const [gross, key, country] of [
    [def.gbp, 'gbpMinor', 'GB'],
    [def.eur, 'eurMinor', 'IE'],
  ]) {
    if (gross == null) continue;
    const net = p.priceList[key];
    assert(
      net + roundHalfUp(net * VAT_BPS[country], 10000) === Math.round(gross * 100),
      `${def.name}: shelf price ${gross} does not round-trip at ${country} VAT; pick a nearby price`,
    );
  }
}
const used = new Map();
for (const o of orders) {
  const c = customers.find((x) => x.id === o.customerId);
  const created = Date.parse(o.createdAt);
  assert(created < NOW, `future order ${o.number}`);
  const ids = o.items.map((i) => i.productId);
  assert(new Set(ids).size === ids.length, `duplicate lines ${o.number}`);
  for (const it of o.items) {
    const p = products.find((x) => x.id === it.productId);
    assert(p, `unknown product in ${o.number}`);
    assert(p.priceList[priceKey(c.orderCurrency)] != null, `${p.name} not priced in ${c.orderCurrency} (${o.number})`);
    assert(it.quantity >= 1 && it.quantity <= 99, `bad qty ${o.number}`);
  }
  if (o.couponCode) {
    const coupon = c.coupons.find((k) => k.code === o.couponCode);
    assert(coupon, `coupon ${o.couponCode} not owned by ${c.email}`);
    assert(coupon && couponMatches(coupon, o.items), `coupon ${o.couponCode} matches no line (${o.number})`);
    if (o.outcome !== 'expired') {
      const key = `${c.id}:${o.couponCode}`;
      assert(!used.has(key), `coupon ${o.couponCode} used twice by ${c.email}`);
      used.set(key, o.number);
    }
  }
  for (const a of o.paymentAttempts) {
    assert(Date.parse(a.at) - created < ORDER_TTL_MS, `attempt after expiry ${o.number}`);
  }
  const last = o.paymentAttempts.at(-1);
  if (o.outcome === 'expired') assert(!last || last.outcome === 'failed', `expired order with success ${o.number}`);
  else assert(last?.outcome === 'succeeded', `paid order without success ${o.number}`);
  if (o.refund) {
    assert(Date.parse(o.refund.completedAt) < NOW, `refund in future ${o.number}`);
    assert(o.refund.reason in REFUND_REASONS, `unknown refund reason ${o.refund.reason} (${o.number})`);
  }
  assert((o.outcome === 'refunded') === Boolean(o.refund), `refund/outcome mismatch ${o.number}`);
}
if (errors.length) {
  console.error(`Seed validation failed:\n  ${errors.join('\n  ')}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Write files in the existing-system shapes
// ---------------------------------------------------------------------------
const customersOut = customers.map((c) => ({
  id: c.id,
  name: c.name,
  email: c.email,
  deliveryCountry: c.deliveryCountry,
  orderCurrency: c.orderCurrency,
  completedOrdersCount: c.completedOrdersCount,
  abandonedOrdersCount: c.abandonedOrdersCount,
  discountCoupons: c.coupons,
}));
const productsOut = products.map(({ _shelfGbp, ...p }) => p);

const write = (file, data) => writeFileSync(join(OUT_DIR, file), `${JSON.stringify(data, null, 2)}\n`);
write('customers.json', customersOut);
write('products.json', productsOut);
write('orders.json', orders);

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const by = (arr, f) => arr.reduce((acc, x) => ((acc[f(x)] = (acc[f(x)] ?? 0) + 1), acc), {});
console.log(
  `customers: ${customersOut.length}`,
  by(customersOut, (c) => `${c.deliveryCountry}/${c.orderCurrency}`),
);
console.log(
  `products:  ${productsOut.length}`,
  by(productsOut, (p) => p.category ?? 'none'),
);
console.log(
  `orders:    ${orders.length}`,
  by(orders, (o) => o.outcome),
);
console.log(
  '  with failed attempts:',
  orders.filter((o) => o.paymentAttempts.some((a) => a.outcome === 'failed')).length,
);
console.log('  with coupon:', orders.filter((o) => o.couponCode).length);
console.log(
  `  numbers ${orders[0].number}–${orders.at(-1).number}, ${orders[0].createdAt.slice(0, 10)} → ${orders.at(-1).createdAt.slice(0, 10)}`,
);
