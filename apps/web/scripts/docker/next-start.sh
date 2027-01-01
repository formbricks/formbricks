#!/bin/sh

set -eu
export NODE_ENV=production

echo "Validating environment variables..."
node /home/nextjs/validate-env.mjs --server

# coreutils' timeout bounds each database step, so a hung connection fails the start instead of blocking it.
run_with_timeout() {
  _timeout_duration="$1"
  _timeout_name="$2"
  shift 2

  echo "Using timeout ($_timeout_duration seconds) for $_timeout_name"
  if ! timeout "$_timeout_duration" "$@"; then
    echo "❌ $_timeout_name failed or timed out after $_timeout_duration seconds"
    echo "📋 This might indicate database connectivity issues"
    exit 1
  fi
}


# Check if migrations should be skipped (e.g., when using Helm migration job)
if [ "${SKIP_STARTUP_MIGRATION:-false}" = "true" ]; then
  echo "⏭️ Skipping startup migrations (handled by migration job)"
else
  echo "🗃️ Running database migrations..."
  run_with_timeout 300 "database migration" node packages/database/dist/scripts/apply-migrations.js
fi

echo "🗃️ Running SAML database setup..."
run_with_timeout 60 "SAML database setup" node packages/database/dist/scripts/create-saml-database.js

echo "✅ Database setup completed"
# Internal to split mode: the API server sets them for the Next.js process it starts. Set by hand they
# would leave a single-process container without job workers, or without a port.
unset FORMBRICKS_BEHIND_API_SERVER FORMBRICKS_NEXT_SOCKET

# Split mode (ADR 0130): the API server is the main process and starts Next.js behind it.
# The environment check above has already refused any other value.
# An explicit heap limit in NODE_OPTIONS is the budget for the container. Two processes share it in
# split mode, so each gets half (at least 64 MB): the API server from here, and Next.js inherits it.
# heap-split:start
halve_heap_option() {
  _node_options=$1
  _heap_megabytes=$(printf '%s' "$_node_options" | sed -n 's/.*--max[-_]old[-_]space[-_]size=\([0-9][0-9]*\).*/\1/p')
  if [ -z "$_heap_megabytes" ]; then
    printf '%s' "$_node_options"
    return
  fi
  _heap_half=$((_heap_megabytes / 2))
  if [ "$_heap_half" -lt 64 ]; then _heap_half=64; fi
  printf '%s' "$_node_options" | sed "s/--max[-_]old[-_]space[-_]size=[0-9][0-9]*/--max-old-space-size=$_heap_half/"
}
# heap-split:end

if [ "${FORMBRICKS_SERVER_MODE:-single}" = "split" ]; then
  if [ -n "${NODE_OPTIONS:-}" ]; then
    NODE_OPTIONS=$(halve_heap_option "$NODE_OPTIONS")
    export NODE_OPTIONS
  fi
  echo "🚀 Starting the API server (Next.js behind it)..."
  exec node apps/web/dist/api-server/index.mjs
fi

echo "🚀 Starting Next.js server..."
exec node apps/web/online-server.js
