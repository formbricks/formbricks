#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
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

