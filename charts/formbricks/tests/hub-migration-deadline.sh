#!/usr/bin/env bash

# The Hub migration Job's activeDeadlineSeconds counts across all its pods, so backoffLimit adds no time.
# Hub builds indexes with CREATE INDEX CONCURRENTLY, which took 265 s at 25M feedback_records rows on fast
# disks and about three times that on slow ones. A killed run restarts the interrupted index from scratch,
# so 900 s failed large installs for good (ENG-4102). The default must leave room for those builds, also
# when the value is removed and the template's own fallback applies.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
readonly SCRIPT_DIR CHART_DIR
readonly EXPECTED_DEFAULT=3600

deadline() {
  helm template qa "${CHART_DIR}" \
    --set formbricks.webappUrl=https://qa.example.com \
    "$@" \
    --show-only templates/hub-migration-job.yaml |
    awk '/^  activeDeadlineSeconds:/ { print $2 }'
}

expect_deadline() {
  local name="$1" expected="$2" actual
  shift 2
  actual="$(deadline "$@")"
  if [[ "${actual}" != "${expected}" ]]; then
    printf 'Hub migration Job %s: expected activeDeadlineSeconds %s, got %s\n' \
      "${name}" "${expected}" "${actual:-<none>}" >&2
    exit 1
  fi
}

expect_deadline "default" "${EXPECTED_DEFAULT}"
expect_deadline "without the value" "${EXPECTED_DEFAULT}" --set hub.migration.activeDeadlineSeconds=null
expect_deadline "override" 7200 --set hub.migration.activeDeadlineSeconds=7200

echo "Hub migration Job deadline leaves room for index migrations on large tables"
