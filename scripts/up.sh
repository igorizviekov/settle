#!/usr/bin/env sh
# Starts the whole stack (store, API ×2, workers ×2, Postgres, Mailpit) in the background,
# waits until it is ready, then prints where to go.
#
#   npm start         keep existing data
#   npm run fresh     wipe the database first and reseed the demo data
set -eu
cd "$(dirname "$0")/.."

STORE_URL="http://localhost:8080"
TIMEOUT_SECONDS=180

if ! docker info >/dev/null 2>&1; then
  echo "Docker isn't running. Start Docker Desktop (or the Docker daemon) and try again." >&2
  exit 1
fi

if [ "${1:-}" = "--fresh" ]; then
  echo "→ Removing containers and data for a fresh start…"
  docker compose down --volumes --remove-orphans
fi

echo "→ Building and starting the stack (the first build takes a few minutes)…"
docker compose up --detach --build

echo "→ Waiting for the store to be ready…"
waited=0
until curl --silent --fail "$STORE_URL/api/health/ready" >/dev/null 2>&1; do
  waited=$((waited + 2))
  if [ "$waited" -ge "$TIMEOUT_SECONDS" ]; then
    echo "The app didn't become ready within ${TIMEOUT_SECONDS}s. See what happened with: docker compose logs" >&2
    exit 1
  fi
  sleep 2
done

cat <<EOF

✓ Settle is running

  Store         $STORE_URL
  Email inbox   http://localhost:8025   (every email the app sends)

  Sign in with a demo account, for example oliver.bennett@example.com (no password).

  Logs          docker compose logs -f
  Stop          npm stop
EOF
