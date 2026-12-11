#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
status=0
worker_pid="${AUTHZED_CI_OUTBOX_PID:-}"
heartbeat_path="${AUTHZED_CI_OUTBOX_HEARTBEAT_PATH:-}"

if [ -z "${worker_pid}" ] || ! kill -0 "${worker_pid}" 2>/dev/null; then
  echo "AuthZed CI outbox worker is not running"
  status=1
else
  worker_command="$(ps -p "${worker_pid}" -o command= || true)"
  if [[ "${worker_command}" != *"authzed-ci-outbox-worker.ts"* ]]; then
    echo "AuthZed CI outbox worker PID no longer identifies the expected process"
    status=1
  fi
fi

if [ -z "${heartbeat_path}" ] || [ ! -f "${heartbeat_path}" ]; then
  echo "AuthZed CI outbox worker heartbeat is missing"
  status=1
else
  heartbeat_age="$(( $(date +%s) - $(stat -c %Y "${heartbeat_path}") ))"
  # The worker emits a heartbeat every 100 ms. Allow 100 missed heartbeats so a loaded
  # runner is not mistaken for a dead worker while still catching a stalled loop.
  if [ "${heartbeat_age}" -gt 10 ]; then
    echo "AuthZed CI outbox worker heartbeat is stale"
    status=1
  fi
fi

if [ -n "${worker_pid}" ]; then
  kill "${worker_pid}" 2>/dev/null || true
fi

exit "${status}"
