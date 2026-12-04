# Seed data

The brief says customers and products are "provided as initial data", but no files came with it. This folder stands in for that hand-over. The data is shaped like an export from a realistic home and workspace retailer selling into the UK and Ireland.

| File | Shape | Contents |
|---|---|---|
| `customers.json` | Existing `Customer` shape from the brief | 26 customers: 13 GB/GBP, 11 IE/EUR, plus 1 GB/EUR and 1 IE/GBP mixed pair |
| `products.json` | Existing `Product` shape from the brief | 35 products: 14 furniture, 14 electronics, 7 uncategorised |
| `orders.json` | Order history (new) | 89 orders from May to Dec 2026: 59 paid, 7 refunded, 23 expired. 22 include declined payment attempts and 13 used a coupon. |

To regenerate the files:

```bash
node seed/generate.mjs
```

The generator is deterministic: the same RNG seed always produces byte-identical files. It also validates the data and fails if anything is inconsistent.

## How the data was built

- **Prices** are written as VAT-inclusive shelf prices (£449.00, €519.00, £89.99), then stored ex-VAT in minor units as the brief requires. Each shelf price is checked to round-trip exactly at the market's standard rate, so the catalogue never shows prices like €1,049.01.
- **Customer counters** (`completedOrdersCount`, `abandonedOrdersCount`) are derived from `orders.json`, so they always match the visible order history.
- **Coupons are single-use.**
  - Paid orders in the history only used coupons that are now `expired: true`.
  - Abandoned orders may reference active coupons, because expiry released them.
  - As a result, every active coupon is still usable.
- **`orders.json` has no money amounts.** The seed loader prices each order with the app's own `priceOrder()`, so pricing logic lives in one place. Each order has:
  - `id` and `number`
  - `customerId` and `createdAt`
  - `items[{productId, quantity}]` and `couponCode`
  - `outcome`: `paid`, `refunded` or `expired`
  - `paymentAttempts[{outcome, failureReason?, at}]`, all within the 10-minute window
  - optionally `refund{reason, requestedAt, completedAt}`, using the reason codes the refund API accepts
- **Emails** use RFC 2606 reserved domains (`example.com/.net/.org`), so they can never reach a real inbox.
- **Names** include accents (Ciarán, Siobhán, Róisín, Seán) and apostrophes (O'Sullivan), which exercises encoding and escaping.

## Demo accounts

| Email | Market | What it shows |
|---|---|---|
| `oliver.bennett@example.com` | GB · GBP · 20% VAT | Established customer: history includes a refund and an abandoned order. Has an electronics-only coupon (HOMEOFFICE15) and a catalogue-wide one (THANKYOU5). |
| `aoife.byrne@example.com` | IE · EUR · 23% VAT | Loyal Irish customer with a 12.5% coupon (LOYALTY12) and a furniture-only coupon (NEWHOME10). |
| `lukas.weber@example.net` | GB delivery · EUR billing | Mixed pair: EUR prices with UK VAT. |
| `declan.quinn@example.org` | IE delivery · GBP billing | Mixed pair: can buy GBP-only items, and pays Irish VAT. |
| `arjun.mehta@example.net` | GB · GBP | Brand-new customer with no orders and a WELCOME10 coupon. |
| `m.khan@example.org` | GB · GBP | Mostly abandoned orders, with a win-back coupon (COMEBACK10). |
| `saoirse.ryan@example.net` | IE · EUR | New customer with no coupons. |

## Catalogue edge cases

| Product | Case |
|---|---|
| Aria Buds Pro Wireless Earbuds | **1 in stock**: race demo with concurrent buyers |
| Pella Walnut Bedside Table | 2 in stock (low-stock badge) |
| Fenwick Bookcase · Keyed Keyboard · Soy Wax Candle | Out of stock, backorders not allowed, so they cannot be ordered |
| Hale Corner Sofa · Kestrel Bed · Lumen 34" · Mesh Wi-Fi | Out of stock but `allowSellingWhenOutOfStock`: backorder / made to order |
| Tate Sideboard · Vista Freeview Recorder | GBP price only |
| Vista Saorview Receiver | EUR price only |
| Linnea Desk Shelf Add-on | No prices at all: "coming soon" |
| 7 uncategorised items (throw, cushion cover, rug…) | Only catalogue-wide (`category: null`) coupons apply |
