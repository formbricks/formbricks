#!/usr/bin/env bash
# Run only against the disposable .env created by the E2E workflow.
set -euo pipefail

sed -i "s|REDIS_URL=.*|REDIS_URL=redis://localhost:6379|" .env
sed -i "s|AUTHZED_CONSISTENCY=.*|AUTHZED_CONSISTENCY=fully_consistent|" .env
echo "" >> .env
echo "E2E_TESTING=1" >> .env
echo "S3_REGION=us-east-1" >> .env
echo "S3_BUCKET_NAME=formbricks-e2e" >> .env
echo "S3_ENDPOINT_URL=http://localhost:9000" >> .env
echo "S3_ACCESS_KEY=devrustfs-service" >> .env
echo "S3_SECRET_KEY=devrustfs-service123" >> .env
echo "S3_FORCE_PATH_STYLE=1" >> .env

# Both E2E servers share the jobs queue. A response webhook must reach Playwright's loopback receiver.
if [ "${E2E_IS_FORK}" != "true" ]; then
  echo "BULLMQ_WORKER_ENABLED=1" >> .env
  echo "DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS=1" >> .env
fi

# The auth journeys (first-run, email-verification, password-reset and invite specs) run against the
# Cloud settings: email verification and password reset on, their links read from MailHog on the
# SMTP port .env.example already points at. The breached-password check is off so no test calls the
# external service, and POSTHOG_KEY is pinned empty so every A/B flag evaluates to false and
# onboarding takes the same path on every run.
sed -i "s|^EMAIL_VERIFICATION_DISABLED=.*|EMAIL_VERIFICATION_DISABLED=0|" .env
sed -i "s|^PASSWORD_RESET_DISABLED=.*|PASSWORD_RESET_DISABLED=0|" .env
sed -i "/^POSTHOG_KEY=/d; /^PASSWORD_HIBP_CHECK_DISABLED=/d" .env
echo "PASSWORD_HIBP_CHECK_DISABLED=1" >> .env
echo "POSTHOG_KEY=" >> .env
grep -qx "EMAIL_VERIFICATION_DISABLED=0" .env
grep -qx "PASSWORD_RESET_DISABLED=0" .env
grep -qx "SMTP_HOST=localhost" .env
grep -qx "SMTP_PORT=1025" .env
