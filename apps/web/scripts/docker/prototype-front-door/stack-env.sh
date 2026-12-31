#!/bin/bash
# PROTOTYPE (ENG-8638): export the server env of a workspace isolated stack (scripts/isolated-stack.sh up <name>)
# so the standalone build can run against it.   source stack-env.sh <name>
_n="${1:?stack name}"; _s="$HOME/.local/state/formbricks-isolated-stack/$_n/stack.env"
_get() { grep "^$1=" "$_s" | tail -1 | cut -d= -f2-; }
_port() { docker port "$_n-$1" "$2" | grep -m1 127.0.0.1 | sed 's/.*://'; }
export NODE_ENV=production
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$(_port pg 5432)/formbricks"
export REDIS_URL="redis://127.0.0.1:$(_port valkey 6379)"
export AUTHZED_ENABLED=true AUTHZED_INSECURE=true AUTHZED_CONSISTENCY=fully_consistent
export AUTHZED_ENDPOINT="127.0.0.1:$(_port spicedb 50051)"
export AUTHZED_SYSTEM_KEY="stack_$(printf '%s' "$_n" | tr '-' '_')"
export AUTHZED_TOKEN="$(_get AUTHZED_TOKEN)" ENCRYPTION_KEY="$(_get ENCRYPTION_KEY)"
export BETTER_AUTH_SECRET="$(_get BETTER_AUTH_SECRET)" CRON_SECRET="$(_get CRON_SECRET)"
export PORT="$(_get WEB_PORT)" HOSTNAME=127.0.0.1
export WEBAPP_URL="http://127.0.0.1:$PORT" BETTER_AUTH_URL="http://127.0.0.1:$PORT"
export CUBEJS_API_URL=http://127.0.0.1:9 CUBEJS_API_SECRET=unused HUB_API_URL=http://127.0.0.1:9 HUB_API_KEY=unused
export E2E_TESTING=1 EMAIL_VERIFICATION_DISABLED=1 PASSWORD_HIBP_CHECK_DISABLED=1 TELEMETRY_DISABLED=1
export TRUSTED_PROXY_HOP_COUNT="${TRUSTED_PROXY_HOP_COUNT:-1}"
