# Settle · Orders module · Solution

## 1. Overview

Demo store for the UK and Ireland implementing the Orders module: catalogue, coupons, per-country VAT, simulated pay-by-bank with a 10-minute window, automatic expiry, confirmation emails, refunds, order history.

Stack: Node.js + TypeScript (Fastify), React 19 + Ant Design, PostgreSQL. Run with `npm start`: store on `localhost:8080`, email inbox on `localhost:8025`.

## 2. Architecture (production)

```mermaid
flowchart LR
  user([Customer browser])

  subgraph Edge
    cdn[CDN<br/>React app]
    lb[Load balancer]
  end

  subgraph App["Application services (stateless, autoscaled)"]
    api[API ×N<br/>Fastify]
    worker[Workers ×M<br/>jobs + expiry sweep]
  end

  db[(PostgreSQL, managed<br/>data + job queue)]

  subgraph External["External providers"]
    idp[Identity provider]
    psp[Pay-by-bank provider]
    mail[Email provider]
  end

  obs[Logs, metrics, alerts]

  user -- HTTPS --> cdn
  cdn -- "/api, same origin" --> lb --> api
  user -. sign in .-> idp
  api -- "orders + jobs,<br/>one transaction" --> db
  worker -- "claim jobs,<br/>expire orders" --> db
  api -- start payment --> psp
  psp -- payment webhook --> lb
  worker -- refunds --> psp
  worker -- emails --> mail
  api & worker -.-> obs
```

| Component | Responsibility | Local stand-in |
|---|---|---|
| CDN + load balancer | Serve the app and `/api` from one origin, spread `/api` across API replicas | Caddy |
| API | Validation, pricing, sessions, order commands and reads, starting payments, payment webhooks | Fastify ×2 |
| Workers | Emails and refunds with retries, expiry sweep every 5 s | Node ×2 |
| PostgreSQL | Source of truth and job queue | Postgres container |
| Identity / payment / email providers | Sign-in, pay by bank and refunds, email delivery | Signed session cookie, in-process simulator, Mailpit (SMTP) |
| Logs, metrics, alerts | Structured logs; alerts on dead jobs and queue delay | JSON logs on stdout |

**Implemented, simulated, needed:**

- **Implemented:** API (stateless, two replicas), workers (two replicas, jobs and expiry sweep), Postgres as data store and job queue, load balancing with retries (Caddy), migrations as a release step, health checks, graceful shutdown.
- **Simulated:** identity (email-only sign-in with a signed cookie), pay by bank (in-process, one transaction), refund provider (in-process, with an idempotency ledger), email delivery (Mailpit catches SMTP).
- **Needed before production:** CDN, managed Postgres, real identity, payment and email providers, secrets management, monitoring and alerting (section 7).

## 3. Technical decisions

- **Scaling:** the API is stateless (signed-token sessions), so replicas can be added freely. Workers scale on queue depth. A high-volume queue can move to SQS or RabbitMQ without changing handlers.
- **Concurrency:** every status change is a guarded conditional `UPDATE` on the payment status; the order status is derived from it, so the two can't disagree. Double clicks, concurrent buyers and pay-versus-expire are safe without distributed locks. A retried order with the same idempotency key returns the same order; the same key with a different basket is rejected.
- **Reliability:** jobs are written in the same transaction as the change that causes them (outbox). They are claimed with a lease and a timeout, a result is recorded only by the current claim, and handlers are idempotent. A refund uses a provider idempotency key, so it's paid once even after a crash.
- **Deploys:** migrations run as a separate step. On shutdown an API replica fails readiness, then drains in-flight requests. The load balancer retries a request on another replica if it never reached the API, and after that only reads and requests with an idempotency key. Time limits (query, drain, job, platform grace) are checked at startup to nest.
- **Expiry:** the database rejects payment after the deadline even if every worker is down. The sweeper then releases stock and coupon.

**Technology choices:**

- **Fastify + Zod:** fast, small, structured logging built in, and in-process request injection for tests. Zod validates every request and the environment at startup.
- **Plain SQL (node-postgres), no ORM:** correctness rests on conditional updates, `SKIP LOCKED` and partial unique indexes, so the SQL stays visible.
- **Postgres as the job queue, not Redis or RabbitMQ:** a job commits in the same transaction as the change that causes it, with one less service to run.
- **Signed JWT session cookie (jose):** any replica verifies it without a session store.
- **React 19 + Vite, Ant Design, TanStack Query:** Ant Design gives accessible components; TanStack Query caches and polls order status while background work runs.
- **Caddy:** serves the app and load-balances `/api`. It re-resolves replica addresses, which nginx open source doesn't.
- **npm workspaces:** API and web share request and response types from one package.
- **Vitest against a real Postgres:** the risky behaviour is in the database (locks, constraints, transactions), so it isn't mocked.

## 4. Business assumptions

- **Identity:** authentication is out of scope. Customers sign in by email only, at checkout or from the header. The order request also carries the email, which must match the signed-in account. An unknown email can't order, and customers see only their own orders.
- **Pricing:** currency and delivery country come from the customer's account (mixed pairs allowed). Products without a price in that currency can't be ordered. Standard VAT (GB 20%, IE 23%) is stored on each order. Discounts apply before VAT, rounded half-up per line in minor units.
- **Coupons:** one per order, owned by the customer, not expired. `category: null` covers all lines; otherwise matching lines only, and no match is rejected. Single-use: reserved on order, freed on expiry, not returned on refund.
- **Stock:** reserved on order, released on expiry, not restocked on refund. Backorders (stock below zero) only if `allowSellingWhenOutOfStock`. 1–99 units per line, 50 lines max.
- **Orders and payments:** orders can't be changed once placed. Simulated pay-by-bank allows unlimited attempts within 10 minutes of creation (database clock), and customers can't cancel.
- **Refunds:** full, once, paid orders only. Self-service and approved automatically, with no time limit and a required reason.
- **Emails:** at-least-once delivery, retried with backoff, then resendable by the customer.
- **Data:** seed data was not provided, so I generated it: 26 customers, 35 products, 89 historical orders, with counters derived from that history.
- **Out of scope:** real authentication, an admin back-office, returns, delivery addresses, VAT rates that change over time.

## 5. Known limitations

- **Sign-in is email only.** Anyone who knows a customer's email can act as them, and sign-in reveals whether an email has an account.
- **No rate limiting** on sign-in, quotes or order creation.
- **Payment is simulated in one transaction.** There is no in-progress state, so a provider confirming a payment after the deadline isn't handled.
- **Emails are at least once.** A worker crash between sending and recording can send a duplicate.
- **Finished jobs are never deleted.** They are the email record the order page reads; clean-up would first copy outcomes onto the order.
- **Overdue stock from other customers is freed by the sweeper** (every 5 s). If every worker is down it stays held, though payment and display stay correct.
- **The basket lives in the browser,** so it doesn't follow the customer to another device. Order status updates are polled, not pushed.

## 6. Testing approach

Tests target what is most likely to go wrong in production: money, concurrency and background work. They run against a real Postgres, with the database reseeded before each test.

- **Pricing (unit):** VAT per country, coupons before VAT, half-up rounding per line, 100% coupons, line totals that always add up.
- **Concurrency:** 10 buyers for the last unit (one wins), double-clicked payment and refund (charged and counted once), two requests with one idempotency key (one order, stock taken once).
- **Expiry:** an overdue order reads as cancelled and refuses payment before the sweeper runs; the sweep releases stock exactly once; an expired order frees its coupon.
- **Background jobs:** a refund job run twice refunds once; a crashed worker's job is reclaimed; a stale result is ignored; failed emails retry, then dead-letter, then can be resent, and never change the order.
- **Rules and access:** coupon eligibility, unpriced and sold-out products, the checkout email must match the session, a key reused for a different basket is rejected, other customers' orders return 404.
- **Operations:** config whose time limits don't nest fails at startup; readiness fails while draining; slow queries are cancelled.
- **End to end:** a smoke test runs one customer journey (order, payment, email, refund) against the Docker stack in CI. `npm run demo:race` shows the last-unit race live.

## 7. Production readiness

- **Providers:** a real identity provider (OIDC). A pay-by-bank integration with signed webhooks, a `processing` state and reconciliation of late or unknown outcomes. An email provider with bounce handling.
- **Infrastructure:** CDN with TLS and a WAF, a container platform that autoscales API and workers and uses the existing health checks, managed Postgres with failover, backups and point-in-time recovery, and connection pooling.
- **Security and config:** secrets in a secrets manager, rate limiting, dependency and image scanning.
- **Operations:** metrics and tracing; alerts on dead jobs, queue delay, delayed refunds, sweeper lag and 5xx rates; a runbook for requeueing dead jobs.
- **Delivery:** CI/CD running the existing checks and smoke test, backward-compatible migrations as a release step, rolling deploys with `SHUTDOWN_DELAY_MS` set to the load balancer's health-check interval.
- **Data:** job retention, customer data retention and erasure (GDPR), an audit log of order changes.
- **Before launch:** a load test of checkout under concurrency, and a security review.

## 8. How AI supported development

Claude Code (Opus 5.5) was used for:

- **Brief:** a requirement-by-requirement design and coverage map. It surfaced the gaps: missing seed data, coupon and refund rules, ownership of the customer counters, the pay-versus-expire race, duplicate submissions. I decided the business rules (section 4).
- **Edge cases:** last-unit and double-payment concurrency, idempotent order creation, a worker crash mid-refund, a load balancer keeping stale replica addresses, overdue orders while workers are down. Each became a test, except the load balancer case, fixed by switching to Caddy.
- **Development:** seed data, API, workers, UI, Docker setup.
- **Testing:** 65 unit and integration tests against Postgres (90% line coverage), an end-to-end smoke test, lint, a pre-commit hook, CI.
- **Cross-LLM check:** GPT-6.2 Sol independently reviewed the design and code.
- **Example interactions:** [ai-session-transcript.md](ai-session-transcript.md), the design conversation from brief to business rules.
