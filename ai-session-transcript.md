# AI session transcript — Orders module design

Exported from a Claude Code session and sanitised.

---

## Turn 1

### User

> Assess the requirements of the @assessment.md, identify the gaps or architecture decisions that unblock full completion. The architecture should be lightweight and straightforward, and at the same time fully address the assessment and be production-ready

### Assistant

tool **Plan:** Check project folder for seed data; Analyse gaps and architecture decisions

tool **Bash** — List project folder contents

```bash
ls -la && find . -maxdepth 3 -not -path '*/node_modules*' -type f | head -50
```

tool **Recap:** The analysis lists the requirement gaps, the assumption I'd make for each one and why, and a lightweight architecture: an API, a worker and Postgres, which also serves as the job queue. No code has been written yet, and the five flagged business rules still need your confirmation.

**Asked:** Should I go with the recommended defaults and start building?

Here's the analysis. For each gap it gives the problem, the decision I'd make and the reason. No code exists yet.

## Architecture

Three processes and one database:

- **web**: React with Vite and TanStack Query.
- **api**: Node/TypeScript on Fastify, with no server-side session state, so you can run as many copies as you like.
- **worker**: the same codebase with a different entry point. It expires unpaid orders, sends confirmation emails and processes refunds.
- **PostgreSQL**: holds the data and also works as the job queue.

The main choice is **Postgres as the queue instead of Redis or RabbitMQ**:

- **No lost or wrong emails:** the email job is saved in the same database transaction that marks the order paid. A crash can't lose the notification, and an email can't go out for a payment that was rolled back.
- **Safe with several workers:** each job is locked by the worker that picks it up (Postgres `SKIP LOCKED`), so no job runs twice at once.
- **Simple to run:** one infrastructure dependency and `docker compose up` locally.
- **Room to grow:** if it ever needs to scale further, a separate broker can be added without changing the business logic.

## Gaps that block a complete build

1. **There's no seed data.** The brief says it's provided, but this folder only has `assessment.md`. I'll write customers and products that cover the edge cases.
2. **Who the customer is decides the price.** Currency, VAT rate and coupons all depend on the customer, so the email is entered at the start of checkout. A "quote" endpoint prices the order on the server for the review screen without saving it.
3. **Products without a price in the customer's currency.** Both prices are optional and there's no currency conversion, so these products can't be ordered by that customer.
4. **Pricing rules.** Everything is calculated per line in minor units (pence/cents). The discount comes off before VAT: GB 20%, IE 23%. Each order saves a copy of its prices and rates, so later price changes don't affect it.
5. **Coupons.** One per order. A category coupon only discounts lines in that category. Using a coupon is protected so two orders placed at the same time can't both take it.
6. **Stock.** Stock is held when the order is created and released if it expires. A product that allows selling when out of stock can go below zero, which shows up as a backorder.
7. **Payment states.** A failed payment can be retried until the 10-minute limit. Expiry doesn't depend on the browser: the worker sweeps for overdue orders every few seconds, so it also survives restarts. Every payment is also checked against the expiry time, so a payment at 9:59 can't race the sweep.
8. **Order counters.** A paid order adds one to the customer's completed count, and an expired order adds one to the abandoned count.
9. **Email retries.** Failed sends are retried with increasing delays. After the last attempt the job is marked failed, the order page says so, and the customer can resend it. Each order queues exactly one confirmation email.
10. **Refunds run in the background.** They go through the same job system and are checked so an order can only be refunded once.
11. **No authentication.** The order list shows all orders, with a filter by email. Unauthenticated access and the ability to check whether an email exists are listed as known limitations.

## Decisions for you or the PM

I've picked a default for each of these:

- Are currency and delivery country always linked?
- Are coupons single-use, and does a refund give the coupon back?
- Is stock held at order creation, and put back on refund?
- Is there a time limit for refunds?
- Is the order list per customer or a back-office view?

To keep the demo practical, the payment window can be shortened (for example to 1 minute) and email failures can be switched on with a setting. That way a reviewer can watch expiry and retries happen without waiting 10 minutes.

---

## Turn 2

### User

> You're saying the orders list shows everyone's orders, filterable by email, because there's no login. I'm thinking of making this app look like one in production, simulating user accounts.

### Assistant

I think simulated accounts are a good idea, as long as they stay clearly a stand-in. The brief puts authentication out of scope, so the aim is to make the app behave like production without implying you built real security.

## Recommended approach: sign in by email, no password

- **Sign-in:** the customer enters an email (or picks one of the seeded customers). The server finds that customer and issues a signed token in an httpOnly cookie. An unknown email is rejected at this point.
- **Stateless sessions:** the signed token isn't stored on the server, so any API instance can check it. That fits the "multiple instances" requirement without adding a session store.
- **The server decides who you are:** every endpoint takes the customer from the session and never from the request body. This is the part that makes it look production-shaped.
  - `GET /orders` returns only your orders, so the email filter goes away.
  - Opening someone else's order returns **404, not 403**, so order IDs can't be probed.
  - Pay and refund also check that you own the order.
- **Prices from the start:** once signed in, the catalogue shows prices in your currency with your country's VAT, and marks products you can't buy.
- **Keep the email step at checkout:** the brief says customers "must provide their email when creating an order". Pre-fill it from the session and have the server check that it matches.
- **Easy to replace:** keep it in one session module and label it in the docs as a stub for a real identity provider (OAuth, magic link). Swapping it changes only that module. Don't add passwords: that would look like real authentication without being secure.

## Demo extras

- **Demo accounts:** with demo mode on, the sign-in dialog lists the seeded customers, so a reviewer can switch accounts in one click.
- **No back-office view:** seeing everyone's orders needs staff roles, which is access management and out of scope. I'd leave it out.

## What it costs

About half a day: sign-in and sign-out endpoints, a check that reads the token, ownership checks, and a sign-in dialog. It also removes the "anyone can see all orders" limitation and makes the email-enumeration issue smaller.

Should I go ahead with sign-in by email?

---

## Turn 3

### User

> Yes, lets do sign in by email.
>
> Do you think the current architecture is straightforward, lightweight, and resilient? Do another round of architecture audit and find places to improve, e.g.:
>
> * no job runs twice at once. what happens when a worker dies mid-job, after an external call (a refund) succeeded but before the result is saved
> * how does the load balancer keep up when API is restarted or replaced
> * what if every worker is down when an order expires

### Assistant

tool **Plan:** Audit failure modes and simplifications

tool **Recap:** The design now covers sign-in by email, with orders limited to the signed-in customer, plus a resilience audit that fixes the weak spots it found and removes two unneeded statuses. It is still a design only: no code exists, and four business rules are waiting on the PM.

**Asked:** Start building the project from this design?

Here's the design with sign-in by email and a second architecture audit. Nothing is built yet; this is still design only. My verdict: the shape was already straightforward and lightweight (an API, a worker and Postgres, no message broker), and I'd keep it. It wasn't resilient yet, though. Fixing the gaps the audit found adds a few rules but no new infrastructure.

**Sign-in:** you sign in with just an email and get a signed cookie that any API instance can check, so no session store is needed. The server takes the customer from the cookie, never from the request. You only see your own orders, and opening someone else's returns 404. The checkout email is pre-filled and must match the signed-in customer.

## Your three questions

**1. A worker dies after the refund succeeded but before saving the result.**
My earlier claim that "no job runs twice at once" was too strong. A job can run more than once, so each job is written to be safe to repeat:

- **Retry:** a worker reserves a job for 60 seconds and gives up on it after 30, so a slow job never outlives its reservation. If the worker dies, the reservation runs out and another worker picks the job up.
- **No double refund:** the retry calls the payment provider again with the same key, `refund:{orderId}`. The provider recognises the key and returns the original refund instead of refunding again. The simulated provider keeps a ledger of keys to behave the same way.
- **No overwriting:** every pickup is numbered, and a result is only saved if that pickup is still the current one. A slow worker that lost its reservation can't overwrite the newer result, even when the same worker picked the job up again.

The customer is refunded once, and the order shows "refunded" up to a minute late.

I also checked the payment step for the same problem. Pay-by-bank is simulated inside the API, so recording the attempt and marking the order paid happen in one database transaction: there's no moment where money has moved but the order hasn't. A real provider would need a "payment in progress" record saved before the call and a worker that reconciles stuck ones. I'd list that as out of scope rather than build it against a simulator.

**2. An API instance is restarted or replaced behind the load balancer.**
Nothing is stored in an API instance's memory: sessions are signed cookies, and duplicate-request keys and jobs are in Postgres. When an instance is told to stop, it:

1. Reports itself as not ready, so a load balancer that routes by readiness stops sending it requests.
2. Waits for that to take effect. It's a setting: the load balancer's health-check interval in production, zero locally.
3. Finishes the requests already in progress, for up to 20 seconds, then exits.

The supporting rules:

- **Two health checks:** "ready" checks the database, but "alive" doesn't. Otherwise a short database blip would restart every instance at once.
- **Migrations:** they run as their own one-off step before any API or worker starts, never on app start, where several instances would run them at once.
- **Load balancer:** nginx resolves replica addresses once at startup and keeps sending traffic to a container that has been replaced. Caddy re-resolves them every few seconds and tries another replica when one can't be reached, so I'd use Caddy.
- **Retries:** the load balancer only retries GET requests.
- **Local demo:** I'd run two API instances behind Caddy, so the reviewer can restart one during traffic and see nothing fail.

**3. Every worker is down when an order expires.**
Expiry now stays correct without any worker running. The worker only does catch-up:

- **Display:** the API shows an order as expired as soon as its deadline passes, because reads go through a view that knows the deadline.
- **Payment:** the API refuses to pay an order past its deadline.
- **Coupons and stock:** before placing a new order, the API expires that customer's own overdue orders, using the same function as the worker, so their coupon and stock are free again. Stock held by other customers' overdue orders comes back when a worker runs.
- **Clock:** all deadline checks use the database's clock, so instances with slightly different clocks can't disagree.

Emails, refunds and abandoned-order counts are delayed but not lost. They wait in the database, and the worker works through them when it comes back.

## Also changed in the audit

- Duplicate-request keys are stored in Postgres, on the order, in the same transaction that creates it. Kept in memory, a retry that reached a different instance would run twice.
- Provider calls (refunds) are never made while a database transaction is open.
- **Simplified:** only the payment status is stored, and the order status is worked out from it, so the two can't disagree. The `refund_failed` status is gone: a failing refund stays "refund pending", keeps retrying, and the order page flags it as delayed after the last attempt.
- Database connections per instance are capped, and finished jobs are deleted after a week.

**Still waiting on the PM:** four business rules: whether currency is tied to the delivery country, whether coupons are single-use, when stock is reserved and restocked, and whether there's a refund time limit.

---

## Turn 4

### User

> A few things I mentioned:
>
> 1. You honour payments that start before the deadline, but the sweeper frees stock and coupons once it passes. If both hit the same order, which wins?
> 2. Finished jobs get deleted after a week. Doesn't the order page read email status from them?
> 3. Same duplicate-request key with a different basket. is that rejected?
> 4. Only retrying GETs is too strict.. A connection failure is safe to retry for any  method. And do the shutdown drain outlat the slowest provider call?
>
> For each: handled or not, the smallest fix, and a test. Tell me which ones you'd just accept as limitations.

### Assistant

tool **Plan:** Check each point against the design

tool **Recap:** All four of your points have an answer and a test, and the trade-offs I'd accept are written down as limitations. It is still a design only; nothing is built or tested.

**Asked:** Start building from this design?

Of your four points, #1 is handled by the design, #2 was a real gap, #3 was partly covered and #4 was half right. Each now has a fix or an explanation and a test. It's still design only; none of these tests exist or have been run.

## 1. Payment before the deadline vs. the sweeper: who wins?

**Handled, because both go through the same order row.**

- Paying locks the order row and checks the deadline with the database clock as of the moment the payment started.
- The sweeper, and checkout's own clean-up, skip locked rows. They expire an order with a conditional update on that row: still unpaid and past the deadline.

So whichever commits first wins and the other changes nothing:

- **Payment first:** the sweeper skips the locked order, then finds it paid. A payment that started before the deadline is honoured even if it finishes just after.
- **Expiry first:** the payment gets a 409 and nothing is recorded as paid.

A separate `processing` status only becomes necessary once the provider call happens outside the transaction, which is the real-provider case I've listed as out of scope.

- **Test:**
  - Paying an overdue order returns 409 even before the sweeper has run. The sweeper then releases its stock exactly once, and a second sweep changes nothing.
  - Two payments of the same order at once charge once and count once.

## 2. Deleted jobs vs. email status on the order page

**Not handled. It does read them.** The order page takes email status from the jobs table, so deleting finished jobs would blank it.

- **Fix:** don't delete them. A few small rows per order is nothing at this volume, and the jobs table doubles as the record of every email sent. If it ever grows enough to matter, copy each email outcome onto the order first, then clean up.
- **Test:** a delivered email shows as sent on the order page. A failed one shows as failed with a resend option, and the provider's error text never reaches the customer.

## 3. Same duplicate-request key, different basket

**Partly handled.** The key is saved with the order in the same transaction, under a unique index. A parallel duplicate waits for the first request and returns its order, and a crash can't leave an order without its key. But a reused key with a different basket silently returned the earlier order.

- **Fix:**
  - Store a fingerprint of the request next to the key: the basket with lines merged and line order ignored, plus the coupon. A mismatch returns 422.
  - The checkout makes a new key whenever the basket or coupon changes.
  - Only order creation takes a key. Paying and refunding are protected by their status checks, so a repeat gets a 409, not a second charge.
- **Test:**
  - Same key with a different basket or coupon returns 422, and only one order exists.
  - Same basket in a different line order returns the same order.
  - The same request sent twice in parallel creates one order and takes stock once.
  - A retried request returns the same order.

## 4. Load balancer retries and shutdown timing

**Retries: you're right.** If the connection fails before the request is sent, the API never saw it, so retrying is safe for any method (this is Caddy's default). After the request was sent, retry reads plus requests with an idempotency key.

**Drain: the numbers were fine, but nothing enforced them.** The API makes no provider calls: payment is simulated in-process, so a request is a handful of database queries. The only provider call, the refund, runs in a worker.

- **Fix:** nested time limits:
  - each database query, lock waits included: 2 s
  - a job, including the refund provider call: 30 s, inside its 60 s reservation
  - waiting for in-flight requests at shutdown: 20 s, then exit anyway
  - platform grace period before a hard kill: 45 s

  The API and worker refuse to start if these don't nest, so raising one limit later can't quietly break shutdown. Workers stop taking new jobs on shutdown and let running ones finish, which the job limit keeps inside the grace period.
- **Test:**
  - A config whose limits don't nest fails at startup.
  - Readiness returns 503 while draining, while liveness stays up.
  - A query that runs past its limit is cancelled.
  - By hand: stop one API instance while requesting the store; every request still succeeds.

## Accepted limitations

- **A failed request doesn't save its key.** Retrying after "out of stock" runs fresh and may succeed. That's the right outcome for the customer.
- **Killing a process outright can drop an in-flight request** and delay a job by up to 60 s. Nothing ends up wrong, just slower.
- **With a real mail server, a crash between sending and saving can send one duplicate confirmation.** That's better than losing one.
- **The load balancer won't retry a payment or refund after it was sent.** They carry no key, and their status checks make it safe for the customer to try again.
- **Finished jobs are kept.** No clean-up until volume calls for it.
- **No** `processing` **payment state.** Payment is simulated in one transaction; a real provider would need it, with reconciliation.
- **Another customer's overdue order frees its stock only when a worker runs**, which is every few seconds unless every worker is down.

---

## Turn 5

### User

> extract the business assumptions that need my call, and let's discuss them here

### Assistant

Here are the business rules that need your decision. The first six are open questions. The rest have defaults I'm fairly confident in, so a quick yes or no is enough. For each I've noted how much work it is to change later.

## Open questions

**1. Is the order currency tied to the delivery country?**
The data allows a GB customer who pays in EUR.

- *My default:* treat them separately. The currency comes from `orderCurrency` and the VAT rate from `deliveryCountry`.
- *Alternative:* enforce GB→GBP and IE→EUR, and reject customer data that doesn't match.
- *Cost to change later:* low, just a check.

**2. Are coupons single-use?**

- *My default:* yes. A coupon is held when the order is placed, freed if the order expires, and used up once paid.
- *Alternative:* reusable until it's marked `expired`. This is simpler, but one coupon could be applied to unlimited orders.
- *Cost to change later:* medium. It affects the coupon data model and how concurrent orders are handled.

**3. Does a refund give the coupon back?**

- *My default:* no. Most shops don't, and it stops people using refunds to recycle a discount.
- *Alternative:* restore it. That's friendlier, but someone could buy, refund and buy again at the same discount.
- *Cost to change later:* trivial.

**4. When is stock taken: when the order is placed, or when it's paid?**

- *My default:* when it's placed, held for up to 10 minutes. Nobody pays for something that has already sold out.
- *Alternative:* when it's paid. Stock isn't locked up by abandoned baskets, but a payment can fail with "sold out" after the customer has already gone through checkout.
- *Cost to change later:* medium.

**5. Does a refund put the items back in stock?**

- *My default:* no. Stock comes back through a returns process when the goods do, and returns are out of scope.
- *Alternative:* yes, assuming the refund happens before dispatch.
- *Cost to change later:* trivial.

**6. Is there a time limit on refunds?**

- *My default:* none. Refunds are self-service and approved automatically, and the customer picks a reason.
- *Alternative:* for example 14 days, which matches the UK and EU cooling-off period for online purchases.
- *Cost to change later:* trivial.

## Defaults I'd keep unless you object

7. **"Completed orders" counts paid orders, and a refund doesn't reduce it.** If "completed" should mean "kept", a refund would subtract one.
8. **A failed payment can be retried until the 10-minute limit.** It isn't a final state.
9. **A payment is checked against the deadline when it starts, using the database clock.** One that starts at 9:59 is honoured, rather than charging the customer and then cancelling the order.
10. **The discount is taken off before VAT, and rounding is done per line.** This is the standard treatment. Your accountant would normally confirm it, but it's unlikely to change.
11. **Coupon scope:** one coupon per order. A category coupon only discounts items in that category, and a coupon with no category discounts the whole order. A category coupon is rejected if nothing in the basket matches it.
12. **Products without a price in your currency can't be bought.** There's no currency conversion.
13. **Backorders:** a product that allows selling when out of stock can go below zero, and the shop labels it "Made to order · ships later".
14. **Order limits:** 1–99 of each item and at most 50 different products per order.
15. **Confirmation emails retry with increasing delays for about 3 hours (10 attempts).** Then the order page shows the failure and the customer can resend it.
16. **No delivery address.** Orders go to the customer's country, because address management is out of scope.

Answer by number, for example "2 yes, 4 at payment", or tell me which ones you want to talk through. Numbers 2 and 4 matter most because they're the hardest to change later.
