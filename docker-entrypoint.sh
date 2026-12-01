#!/bin/sh
# Applies pending migrations, optionally seeds, then runs the requested process.
#
#   docker-entrypoint.sh api      → migrate, seed once, start the API
#   docker-entrypoint.sh worker   → wait for the API's migration, start worker
#
# Controlled by:
#   RUN_MIGRATIONS=false   skip migrations (e.g. when running them separately)
#   SEED=true              seed demo data (only runs when the users table is empty)
set -e

if [ -z "$DATABASE_URL" ]; then
  echo "[entrypoint] DATABASE_URL is not set — refusing to start." >&2
  echo "[entrypoint] Set it in docker-compose.yml or pass -e DATABASE_URL=..." >&2
  exit 1
fi

if [ "$RUN_MIGRATIONS" != "false" ]; then
  echo "[entrypoint] applying migrations…"
  # Retry: the database container may still be starting up.
  attempt=1
  # Use the CLI entrypoint directly: node_modules/.bin/prisma is a symlink
  # that some archive/extractor turns into a copy, breaking wasm resolution.
  until node node_modules/prisma/build/index.js migrate deploy; do
    if [ "$attempt" -ge 10 ]; then
      echo "[entrypoint] migrations failed after $attempt attempts" >&2
      exit 1
    fi
    echo "[entrypoint] database not ready (attempt $attempt) — retrying in 3s"
    attempt=$((attempt + 1))
    sleep 3
  done
  echo "[entrypoint] migrations applied"
fi

if [ "$SEED" = "true" ]; then
  echo "[entrypoint] seeding demo data (skipped if data already exists)…"
  node --import tsx scripts/seed.ts || echo "[entrypoint] seed skipped"
fi

case "$1" in
  api)
    echo "[entrypoint] starting API on :${PORT:-3000}"
    exec node --import tsx apps/api/src/server.ts
    ;;
  worker)
    echo "[entrypoint] starting worker"
    exec node --import tsx apps/worker/src/worker.ts
    ;;
  *)
    exec "$@"
    ;;
esac
