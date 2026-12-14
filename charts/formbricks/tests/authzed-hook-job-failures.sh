#!/usr/bin/env bash

# ENG-3957: a failed AuthZed hook Job must fail the release quickly and keep its blocker output.
# A TTL deleted the failed Job (and the Pod logs that explain the blocker) before Helm reported it,
# so Helm only printed `status: NotFound`. The hook delete policies already remove successful Jobs
# and replace a failed one on the next run, so these hooks need no TTL.
set -euo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="${CHART_DIR:-$(cd -- "${SCRIPT_DIR}/.." && pwd)}"

render() {
  helm template qa "${CHART_DIR}" \
    --set formbricks.webappUrl=https://qa.example.com \
    --set global.postgresql.auth.password=test-password \
    --set global.postgresql.auth.postgresPassword=test-password \
    --set authzed.enabled=true \
    "$@"
}

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

expect_no_ttl() {
  grep -qxF 'kind: Job' <<<"$2" || fail "$1 did not render a Job."
  if grep -q 'ttlSecondsAfterFinished:' <<<"$2"; then
    fail "$1 must not set ttlSecondsAfterFinished: the TTL deletes a failed hook Job and its blocker output before Helm reports it."
  fi
}

install_gate="$(render --show-only templates/authzed-initialize-job.yaml)"
upgrade_gate="$(render --is-upgrade --set authzed.migrationAcknowledged=true \
  --show-only templates/authzed-initialize-job.yaml)"
bootstrap="$(render --set authzed.mode=selfHosted --show-only templates/authzed-postgresql-bootstrap.yaml)"

expect_no_ttl 'The AuthZed install hook' "${install_gate}"
expect_no_ttl 'The AuthZed upgrade gate' "${upgrade_gate}"
expect_no_ttl 'The AuthZed PostgreSQL bootstrap hook' "${bootstrap}"

# The upgrade gate only runs the read-only `upgrade check`: report its first blocker instead of
# retrying it, so Helm surfaces the failure without delay.
grep -qxF '  backoffLimit: 0' <<<"${upgrade_gate}" ||
  fail 'The AuthZed upgrade gate must fail on its first blocked check (backoffLimit: 0).'
# The install hook keeps one retry for a Pod lost to its node; it already waits for AuthZed itself.
grep -qxF '  backoffLimit: 1' <<<"${install_gate}" ||
  fail 'The AuthZed install hook must keep its single retry.'
