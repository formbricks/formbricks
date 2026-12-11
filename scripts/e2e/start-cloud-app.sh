#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
if [ -z "${STRIPE_SECRET_KEY}" ]; then
  echo "::error::E2E_STRIPE_SECRET_KEY is empty. The billing page cannot render without the Stripe sandbox catalog."
  exit 1
fi
cd apps/web
NODE_ENV=test \
  IS_FORMBRICKS_CLOUD=1 \
  WEBAPP_URL=http://localhost:3001 \
  NEXTAUTH_URL=http://localhost:3001/api/auth \
  BETTER_AUTH_URL=http://localhost:3001 \
  POSTHOG_KEY= \
  pnpm exec next start -p 3001 --keepAliveTimeout 70000 > ../../app-cloud.log 2>&1 &
cd ../..
for attempt in {1..30}; do
  if [ "$(curl -o /dev/null -s -w "%{http_code}" http://localhost:3001/health)" = "200" ]; then
    echo "Cloud application is ready."
    exit 0
  fi
  sleep 2
done
echo "Cloud application failed to start in time."
exit 1
