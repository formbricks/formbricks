#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
set -euo pipefail
source "$RUNNER_TEMP/formbricks-ci/ci-network.sh"
readonly MAILHOG_IMAGE=arjenz/mailhog@sha256:912163b2b770119c9d105d610b8366d3afd93d06aa0b41611380767e6deb6094
ci_pull_image "${MAILHOG_IMAGE}"
docker run -d --name mailhog -p 1025:1025 -p 8025:8025 "${MAILHOG_IMAGE}"
for attempt in {1..30}; do
  if curl -fsS http://localhost:8025/api/v2/messages > /dev/null; then
    echo "MailHog is ready."
    exit 0
  fi
  sleep 1
done
echo "::error::MailHog did not become ready."
exit 1
