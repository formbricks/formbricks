#!/usr/bin/env bash
# helm package accepts stale subcharts. Compare the metadata Helm reads, even for disabled dependencies.
set -euo pipefail

chart_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$chart_dir"

pinned_dependencies() {
  yq -e '.dependencies[] | .name + " " + .version' "$1" | sort
}

locked="$(pinned_dependencies Chart.lock)"
declared="$(pinned_dependencies Chart.yaml)"
if ! diff -u --label Chart.lock --label Chart.yaml <(echo "$locked") <(echo "$declared"); then
  echo "Update Chart.lock to match the pinned dependencies in Chart.yaml." >&2
  exit 1
fi

vendored="$(
  for chart in charts/*; do
    helm show chart "$chart" | yq -e '.name + " " + .version' || exit 1
  done | sort
)"
if ! diff -u --label Chart.lock --label charts/ <(echo "$locked") <(echo "$vendored"); then
  echo "Run helm dependency build charts/formbricks and commit the updated subcharts." >&2
  exit 1
fi
