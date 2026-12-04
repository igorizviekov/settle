/**
 * Last-unit race demo: several customers try to buy the only
 * "Aria Buds Pro Wireless Earbuds" at the same moment. Exactly one order should succeed.
 *
 *   npm run demo:race                       against the Compose stack (http://localhost:8080)
 *   BASE_URL=http://localhost:5173 npm run demo:race
 */
export {};

interface CatalogueResponse {
  products: Array<{ id: string; name: string; stockLeft: number | null; maxQuantity: number }>;
}
interface OrderResponse {
  number?: number;
  code?: string;
}

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8080';
const ATTEMPTS = Number(process.env.ATTEMPTS ?? 20);
const PRODUCT = 'Aria Buds Pro Wireless Earbuds';
const CUSTOMERS = [
  'oliver.bennett@example.com',
  'amelia.clarke@example.com',
  'priya.shah@example.net',
  'grace.mitchell@example.com',
  'hannah.price@example.com',
];

async function signIn(email: string): Promise<{ cookie: string; email: string }> {
  const res = await fetch(`${BASE_URL}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) throw new Error(`Sign-in failed for ${email}: ${res.status}`);
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('No session cookie returned');
  return { cookie, email };
}

const catalogue = (await fetch(`${BASE_URL}/api/products?currency=GBP&country=GB`).then((r) =>
  r.json(),
)) as CatalogueResponse;
const product = catalogue.products.find((p) => p.name === PRODUCT);
if (!product) throw new Error(`${PRODUCT} not found`);
console.log(
  `${PRODUCT}: ${product.stockLeft ?? (product.maxQuantity ? 'plenty' : 0)} in stock. Firing ${ATTEMPTS} orders at once…\n`,
);

const cookies = await Promise.all(CUSTOMERS.map(signIn));
const results = await Promise.all(
  Array.from({ length: ATTEMPTS }, async (_, i) => {
    const res = await fetch(`${BASE_URL}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookies[i % cookies.length]!.cookie,
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        email: cookies[i % cookies.length]!.email,
        items: [{ productId: product.id, quantity: 1 }],
      }),
    });
    const body = (await res.json()) as OrderResponse;
    return {
      status: res.status,
      instance: res.headers.get('x-instance-id'),
      created: res.status === 201,
      detail: body.number ? `order #${body.number}` : (body.code ?? 'UNKNOWN'),
    };
  }),
);

const tally = new Map<string, number>();
for (const r of results) {
  const key = `${r.status} ${r.created ? 'CREATED' : r.detail}`;
  tally.set(key, (tally.get(key) ?? 0) + 1);
}
for (const [k, n] of tally) console.log(`  ${n.toString().padStart(2)} × ${k}`);
const winner = results.find((r) => r.status === 201);
console.log(`\nServed by ${new Set(results.map((r) => r.instance)).size} API instance(s).`);
console.log(
  winner
    ? `Winner: ${winner.detail}. It holds the unit for 10 minutes unless paid.`
    : 'No order succeeded (is the unit already reserved by an earlier run?)',
);
