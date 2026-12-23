#!/bin/sh
set -eu

# Compose supplies the raw PostgreSQL credentials. Encode them as URL components.
if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL="$(bun -e '
  const { POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB } = process.env;
  if (!POSTGRES_USER || !POSTGRES_PASSWORD || !POSTGRES_DB) {
    throw new Error("Set the Compose PostgreSQL credentials.");
  }
  const url = new URL("postgresql://postgres:5432/");
  url.username = encodeURIComponent(POSTGRES_USER);
  url.password = encodeURIComponent(POSTGRES_PASSWORD);
  url.pathname = "/" + encodeURIComponent(POSTGRES_DB);
  console.write(url.href);
')"
  export DATABASE_URL
fi

if [ -n "${WORKER_READY_FILE:-}" ]; then
  rm -f -- "$WORKER_READY_FILE"
fi
exec "$@"
