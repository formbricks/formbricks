#!/usr/bin/env bash
# The workflow may be newer than the PR head under test. Only use the staging
# protocol when the checked-out app knows it. Never print a key to Actions.
set -euo pipefail

key="${ENTERPRISE_LICENSE_KEY:-}"
if [[ -f apps/web/modules/ee/license-check/lib/development-license.ts && -n "${DEVELOPMENT_LICENSE_KEY:-}" ]]; then
  key="$DEVELOPMENT_LICENSE_KEY"
  key="${key#"${key%%[![:space:]]*}"}"
  key="${key%"${key##*[![:space:]]}"}"
  if [[ ! "$key" =~ ^dev_[0-9a-f]{64}$ ]]; then
    echo "::error::Invalid DEVELOPMENT_LICENSE_KEY format." >&2
    exit 1
  fi
  sed -i '/^ENVIRONMENT=/d' .env
  echo 'ENVIRONMENT=staging' >> .env
  echo 'CI_DEVELOPMENT_LICENSE=1' >> "$GITHUB_ENV"
fi
sed -i '/^ENTERPRISE_LICENSE_KEY=/d' .env
printf 'ENTERPRISE_LICENSE_KEY=%s\n' "$key" >> .env
