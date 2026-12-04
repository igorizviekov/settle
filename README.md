# Settle · Orders module

**Settle** is a demo home and workspace store for the UK and Ireland, built for the Fena full-stack assessment. It implements the Orders module:

- browsing a catalogue with VAT-inclusive prices
- ordering with coupons and per-country VAT
- simulated pay-by-bank, with automatic expiry of unpaid orders after 10 minutes
- confirmation emails, refunds and order history

The production architecture, technical decisions, assumptions, known limitations, testing approach, production readiness and AI usage are in [SOLUTION.md](SOLUTION.md).  
A transcript from a session with AI is in [ai-session-transcript.md](ai-session-transcript.md).

## Run it locally

You need Docker with Compose v2 running, and Node.js 22+ for the `npm` commands. From the repo root:

```bash
npm start
```

This builds and starts everything in the background: the store (frontend), API, workers, database and email inbox. It waits until the app is ready, then prints the links. The database is migrated and seeded with demo data on first start. No local `npm install` is needed; everything is built inside Docker.

| URL | What |
|---|---|
| http://localhost:8080 | The store |
| http://localhost:8025 | Mailpit: the inbox for every email the app sends |

Sign in with a demo account from the sign-in dialog, for example `oliver.bennett@example.com`. There are no passwords; identity is simulated.

| Command | What it does |
|---|---|
| `npm start` | Start, keeping existing data |
| `npm run fresh` | Wipe the database and start from scratch with fresh demo data |
| `npm stop` | Stop everything; data is kept for the next `npm start` |

Without npm, `docker compose up --build` does the same as `npm start`, in the foreground.

## Architecture

```
browser ─▶ Caddy ─▶ API ×2 ─▶ PostgreSQL ◀─ Worker ×2 ─▶ Mailpit (SMTP)
          (SPA + load balancer)   (data + job queue)
```

- **Caddy** serves the React app and load-balances `/api` across the API replicas.
- **API (Fastify):** stateless, so any replica can serve any request. Sessions are signed cookies, and every status change is a guarded database update, which keeps double clicks, retries and concurrent buyers safe.
- **PostgreSQL** holds all state and doubles as the job queue. A job is written in the same transaction as the change that causes it, so an email or refund job can't be lost or sent twice.
- **Workers** run the background work:
  - sending emails, with retries and backoff
  - processing refunds through an idempotent simulated provider
  - an expiry sweep every 5 s that cancels unpaid orders after 10 minutes, even with no browser open
- **Web** is React 19 with Ant Design

```
apps/api         API, worker and migration entrypoints; domain logic, job queue, tests
apps/web         React app
packages/shared  Types shared by API and web
seed             Deterministic generator for the demo data, and the JSON it produces
infra            Dockerfiles and Caddyfile
```

## Scripts

Run these from the repo root. Development, tests and the demo scripts need Postgres: either the full stack (`npm start`), or just `docker compose up -d postgres mailpit`.

### Development

| Command | What it does |
|---|---|
| `npm install` | Installs dependencies and sets up the Git pre-commit hook |
| `npm run dev` | API, worker and web app with hot reload, on http://localhost:5173 |
| `npm run db:migrate` | Applies migrations, and seeds the database if it's empty |
| `npm run db:reset` | Drops everything, then migrates and reseeds |
| `npm run seed:generate` | Regenerates the demo data in `seed/` |
| `npm run build` | Production builds of the API and the web app |

### Quality

| Command | What it does |
|---|---|
| `npm run verify` | Everything CI checks: formatting, lint, typecheck, tests with coverage, build and dependency audit (~30 s) |
| `npm test` | Unit and integration tests against a throwaway test database |
| `npm run test:coverage` | Tests, failing if coverage drops below its floor |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript in every workspace |
| `npm run format` / `npm run format:check` | Prettier: fix formatting, or only check it |
| `npm run smoke` | One full customer journey against the running stack, from order through email to refund. Set `BASE_URL` to target another environment. |
| `npm run demo:race` | 20 customers order the last item in stock at once. Exactly one succeeds. |

A pre-commit hook lints and formats the files you're committing, then typechecks. CI (`.github/workflows/ci.yml`) runs `verify`, then the smoke test against the Docker stack.

### Single workspace

| Command | What it does |
|---|---|
| `npm run start -w @settle/api` | Runs the built API (`dist/server.js`) |
| `npm run preview -w @settle/web` | Serves the built web app |

## Settings

Pass these before `docker compose up -d` to try the background behaviour, for example `ORDER_TTL_MINUTES=1 docker compose up -d`.

| Variable | Default | Effect |
|---|---|---|
| `ORDER_TTL_MINUTES` | 10 | Payment window before an unpaid order expires |
| `EMAIL_FAILURE_RATE` | 0 | Share of emails that fail (0–1), to show retries |
| `REFUND_FAILURE_RATE` | 0 | Share of refund attempts that fail (0–1) |
| `REFUND_DELAY_MS` | 3000 | Simulated refund provider latency |
| `JOB_MAX_ATTEMPTS` | 10 | Retries before a job is given up on |
