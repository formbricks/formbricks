#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
sed -i "s|^EMAIL_VERIFICATION_DISABLED=.*|EMAIL_VERIFICATION_DISABLED=0|" .env
sed -i "s|^PASSWORD_RESET_DISABLED=.*|PASSWORD_RESET_DISABLED=0|" .env
sed -i "/^POSTHOG_KEY=/d; /^PASSWORD_HIBP_CHECK_DISABLED=/d" .env
echo "PASSWORD_HIBP_CHECK_DISABLED=1" >> .env
echo "POSTHOG_KEY=" >> .env
grep -qx "EMAIL_VERIFICATION_DISABLED=0" .env
grep -qx "PASSWORD_RESET_DISABLED=0" .env
grep -qx "SMTP_HOST=localhost" .env
grep -qx "SMTP_PORT=1025" .env
