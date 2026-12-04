/**
 * Post-deploy smoke test: one real customer journey against a running stack, end to end through
 * the load balancer, API, database, worker and mail server. Exits non-zero on the first failure.
 *
 *   npm run smoke                                  against `docker compose up` (localhost:8080)
 *   BASE_URL=https://staging.example npm run smoke
 *
 * It creates a real order and refunds it, so run it against local or staging, not production data.
 */
export {};

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const EMAIL = process.env.SMOKE_EMAIL ?? 'oliver.bennett@example.com';
const READY_TIMEOUT_MS = Number(process.env.SMOKE_READY_TIMEOUT_MS ?? 120_000);

let cookie = '';
const started = Date.now();

function pass(step: string, detail = '') {
  console.log(`  ✓ ${step}${detail ? ` · ${detail}` : ''}`);
}

function fail(step: string, detail: unknown): never {
  console.error(`  ✗ ${step}\n    ${detail instanceof Error ? detail.message : JSON.stringify(detail)}`);
  process.exit(1);
}

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as T };
}

async function poll<T>(step: string, check: () => Promise<T | null>, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) fail(step, `not reached within ${timeoutMs / 1000}s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

console.log(`Smoke test against ${BASE_URL}\n`);

// 1. The stack is up and the database is reachable through the load balancer.
await poll(
  'API ready',
  async () => ((await api('GET', '/health/ready')).status === 200 ? true : null),
  READY_TIMEOUT_MS,
);
pass('API ready');

const instances = new Set<string>();
for (let i = 0; i < 6; i++) instances.add((await api('GET', '/health/live')).headers.get('x-instance-id') ?? '?');
pass('Load balancer', `${instances.size} API instance(s) answered`);

// 2. Catalogue.
type Product = { id: string; name: string; maxQuantity: number; price: { grossMinor: number } | null };
const catalogue = await api<{ products: Product[] }>('GET', '/products?currency=GBP&country=GB');
const product = catalogue.body?.products.find((p) => p.price && p.maxQuantity >= 5);
if (catalogue.status !== 200 || !product) fail('Catalogue', catalogue);
pass('Catalogue', `${catalogue.body.products.length} products`);

// 3. Simulated sign-in.
const session = await api<{ customer: { name: string } }>('POST', '/auth/session', { email: EMAIL });
cookie = session.headers.get('set-cookie')?.split(';')[0] ?? '';
if (session.status !== 200 || !cookie) fail('Sign in', session);
pass('Sign in', session.body.customer.name);

// 4. Quote, then order (idempotent), then pay.
const items = [{ productId: product.id, quantity: 1 }];
const quote = await api<{ totalMinor: number }>('POST', '/orders/quote', { items });
if (quote.status !== 200) fail('Quote', quote);
pass('Quote', `total ${quote.body.totalMinor} minor units`);

type Order = {
  id: string;
  number: number;
  paymentStatus: string;
  confirmationEmail: { status: string };
  refundEmail: { status: string };
};
const key = `smoke-${Date.now()}`;
const created = await api<Order>('POST', '/orders', { email: EMAIL, items }, { 'Idempotency-Key': key });
const replay = await api<Order>('POST', '/orders', { email: EMAIL, items }, { 'Idempotency-Key': key });
if (created.status !== 201 || created.body.paymentStatus !== 'awaiting_payment') fail('Create order', created);
if (replay.status !== 200 || replay.body.id !== created.body.id) fail('Idempotent retry', replay);
const order = created.body;
pass('Create order', `#${order.number}, idempotent retry returned the same order`);

const paid = await api<Order>('POST', `/orders/${order.id}/payments`, { outcome: 'success', bank: 'Barclays' });
if (paid.status !== 200 || paid.body.paymentStatus !== 'paid') fail('Pay', paid);
pass('Pay by bank (simulated)');

// 5. Background work: the worker sends the email through SMTP.
await poll('Confirmation email sent by worker', async () => {
  const o = await api<Order>('GET', `/orders/${order.id}`);
  return o.body.confirmationEmail.status === 'sent' ? true : null;
});
pass('Confirmation email sent by worker');

const inbox = await fetch(
  `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`subject:"Order #${order.number} confirmed"`)}`,
)
  .then((r) => (r.ok ? (r.json() as Promise<{ total: number }>) : null))
  .catch(() => null);
if (inbox) {
  if (inbox.total < 1) fail('Email delivered to Mailpit', inbox);
  pass('Email delivered to Mailpit');
} else {
  console.log('  - Mailpit not reachable; skipped inbox check');
}

// 6. Refund processed asynchronously, then refund email.
const refund = await api<Order>('POST', `/orders/${order.id}/refund`, { reason: 'other' });
if (refund.status !== 202) fail('Request refund', refund);
await poll('Refund processed by worker', async () => {
  const o = await api<Order>('GET', `/orders/${order.id}`);
  return o.body.paymentStatus === 'refunded' && o.body.refundEmail.status === 'sent' ? true : null;
});
pass('Refund processed and refund email sent');

console.log(`\nSmoke test passed in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
