#!/usr/bin/env bash
# The E2E job runs each phase as a separate step, with the same workflow revision even on older PRs.
set -e -o pipefail

# Survey visibility is enforced for the whole suite — the state production runs in. Same order as
# api-v3-contract-tests.yml: converge the workspace scope, converge the survey scope and set its
# readiness marker, then drain what the backfill queued so the outbox worker starts from a clean
# outbox. With the marker set, a survey a person creates starts restricted and Activate asks who can
# view it; specs answer through `activateSurvey` (apps/web/playwright/utils/helper.ts).
#
# The backfill CLI prints its one-line JSON result and then does not exit, so each call is bounded:
# once the result is complete the command is stopped and judged by the status it printed, and a
# call that never prints one fails at its deadline instead of stalling the job.
project() {
  set -uo pipefail

  # The result is the last line of stdout that is a JSON object; anything pnpm prints first is
  # ignored.
  result_of() { grep '^{' "$1" | tail -n 1; }

  run_authzed_cli() {
    local out="$1"
    shift
    local raw="${out}.stdout"
    : > "${raw}"
    # `timeout` runs the command in its own process group and forwards the TERM below to it,
    # so the pnpm -> dotenv -> tsx -> node chain goes down together.
    timeout --kill-after=5s 90s "$@" > "${raw}" &
    local pid=$!
    while kill -0 "${pid}" 2>/dev/null; do
      if result_of "${raw}" | jq -e . > /dev/null 2>&1; then
        kill -TERM "${pid}" 2>/dev/null || true
        break
      fi
      sleep 0.5
    done
    wait "${pid}" 2>/dev/null || true
    result_of "${raw}" > "${out}"

    case "$(jq -r '.status // empty' "${out}" 2>/dev/null)" in
      reconciled | drained) return 0 ;;
      drifted) return 2 ;;
      *) return 1 ;;
    esac
  }

  started_at=${SECONDS}
  status=0
  run_authzed_cli /tmp/authzed-backfill.json pnpm authzed:backfill --apply || status=$?
  if [ "${status}" -eq 0 ]; then
    run_authzed_cli /tmp/authzed-survey-backfill.json \
      pnpm authzed:backfill --scope=survey --apply --mark-ready || status=$?
  fi
  if [ "${status}" -eq 0 ]; then
    run_authzed_cli /tmp/authzed-outbox-drain.json pnpm authzed:outbox drain || status=$?
  fi

  # Aggregate evidence only: the detailed report contains disposable fixture identifiers.
  jq -c '{status, code, counters, truncated}' /tmp/authzed-backfill.json 2>/dev/null || true
  jq -c '{status, code, counters, truncated, readiness}' /tmp/authzed-survey-backfill.json 2>/dev/null || true
  jq -c '{status, delivered, remaining, deadLettered}' /tmp/authzed-outbox-drain.json 2>/dev/null || true
  echo "AuthZed projection took $((SECONDS - started_at))s"
  if [ "${status}" -ne 0 ]; then
    echo "::error::AuthZed backfill or outbox drain did not converge (exit ${status}). See the results above."
    exit "${status}"
  fi

  # The marker is what every restricted-survey assertion rests on, so check the row itself rather
  # than trusting the CLI's report of having written it.
  database_url="$(sed -n 's/^DATABASE_URL=//p' .env | tail -n 1 | tr -d "'\"")"
  ready="$(psql "${database_url%%\?*}" -tAc \
    "SELECT \"readyAt\" IS NOT NULL FROM \"AuthzedProjectionScopeState\" WHERE scope = 'survey'")"
  if [ "${ready}" != "t" ]; then
    echo "::error::The survey readiness marker is not set after --mark-ready (got '${ready}')."
    exit 1
  fi
  echo "Survey readiness marker is set."
}

# Playwright fixtures seed authorization source rows directly through Prisma. That intentionally
# bypasses product services, so run the real durable delivery processor at a test-only cadence
# rather than duplicating relationship writes in fixture code or waiting for the 5-second schedule.
start() {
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
}

verify() {
  status=0
  worker_pid="${AUTHZED_CI_OUTBOX_PID:-}"
  heartbeat_path="${AUTHZED_CI_OUTBOX_HEARTBEAT_PATH:-}"

  if [ -z "${worker_pid}" ] || ! kill -0 "${worker_pid}" 2>/dev/null; then
    echo "AuthZed CI outbox worker is not running"
    status=1
  else
    worker_command="$(ps -p "${worker_pid}" -o command= || true)"
    if [[ "${worker_command}" != *"authzed-ci-outbox-worker.ts"* ]]; then
      worker_pid=""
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
}

case "${1:-}" in
  project) project ;;
  start) start ;;
  verify) verify ;;
  *) echo "Usage: $0 project|start|verify" >&2; exit 2 ;;
esac
