#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
heartbeat_path="${RUNNER_TEMP}/formbricks-authzed-outbox-worker.heartbeat"
rm -f "${heartbeat_path}"
cd apps/web
AUTHZED_CI_OUTBOX_HEARTBEAT_PATH="${heartbeat_path}" \
  node --env-file=../../.env --conditions=react-server --import tsx \
  scripts/authzed-ci-outbox-worker.ts \
  > ../../authzed-outbox.log 2>&1 &
worker_pid="$!"
cd ../..
echo "AUTHZED_CI_OUTBOX_HEARTBEAT_PATH=${heartbeat_path}" >> "$GITHUB_ENV"
echo "AUTHZED_CI_OUTBOX_PID=${worker_pid}" >> "$GITHUB_ENV"

for attempt in {1..600}; do
  if ! kill -0 "${worker_pid}" 2>/dev/null; then
    echo "AuthZed CI outbox worker exited before becoming ready"
    exit 1
  fi
  if [ -f "${heartbeat_path}" ]; then
    exit 0
  fi
  sleep 0.1
done

echo "AuthZed CI outbox worker did not publish its readiness heartbeat after ${attempt} attempts"
exit 1
