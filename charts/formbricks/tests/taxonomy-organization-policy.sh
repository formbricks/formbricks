#!/usr/bin/env bash
set -euo pipefail
readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
render_dir="$(mktemp -d)"
trap 'rm -rf "$render_dir"' EXIT
# `! grep` never fails a script under `set -e`, so every absence check goes through this.
expect_absent() {
  if grep -q -- "$1" "$2"; then
    echo "Expected $(basename "$2") not to contain: $1" >&2
    exit 1
  fi
}

render() {
  helm template qa "$CHART_DIR" \
    --set formbricks.webappUrl=https://qa.example.com \
    --set taxonomy.enabled=true --set hub.worker.enabled=true \
    --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
    --set-string taxonomy.llm.contextWindowTokens=65536 "$@"
}
render --show-only templates/deployment.yaml >"$render_dir/web.yaml"
render --show-only templates/hub-worker-deployment.yaml >"$render_dir/worker.yaml"
render --show-only templates/taxonomy-policy-secret.yaml >"$render_dir/secret.yaml"
for file in web worker; do
  test "$(grep -c 'name: TAXONOMY_ORGANIZATION_POLICY_TOKEN$' "$render_dir/$file.yaml")" -eq 1
  grep -A5 'name: TAXONOMY_ORGANIZATION_POLICY_TOKEN$' "$render_dir/$file.yaml" | grep -q 'name: formbricks-taxonomy-policy$'
  grep -A5 'name: TAXONOMY_ORGANIZATION_POLICY_TOKEN$' "$render_dir/$file.yaml" | grep -q 'key: "TAXONOMY_ORGANIZATION_POLICY_TOKEN"$'
done
grep -A1 'name: TAXONOMY_ORGANIZATION_POLICY_URL$' "$render_dir/worker.yaml" | grep -q 'value: "http://formbricks:3000/api/v1/hub/taxonomy-policy"'
grep -q 'name: TAXONOMY_SERVICE_URL$' "$render_dir/worker.yaml"
grep -q 'name: TAXONOMY_SERVICE_TOKEN$' "$render_dir/worker.yaml"
grep -q '^  "TAXONOMY_ORGANIZATION_POLICY_TOKEN": ' "$render_dir/secret.yaml"
render --set taxonomy.autoConfigureHub=false --show-only templates/hub-worker-deployment.yaml >"$render_dir/manual.yaml"
expect_absent 'name: TAXONOMY_ORGANIZATION_POLICY_' "$render_dir/manual.yaml"
printf 'Organization AI policy chart wiring passed.\n'

render --set deployment.env.TAXONOMY_ORGANIZATION_POLICY_TOKEN=ignored-override --show-only templates/deployment.yaml >"$render_dir/override.yaml"
test "$(grep -c 'name: TAXONOMY_ORGANIZATION_POLICY_TOKEN$' "$render_dir/override.yaml")" -eq 1
expect_absent 'ignored-override' "$render_dir/override.yaml"
render --set deployment.env.BASE_PATH=/feedback --show-only templates/hub-worker-deployment.yaml >"$render_dir/prefix.yaml"
grep -A1 'name: TAXONOMY_ORGANIZATION_POLICY_URL$' "$render_dir/prefix.yaml" | grep -q 'value: "http://formbricks:3000/feedback/api/v1/hub/taxonomy-policy"'
render --set hub.worker.env.TAXONOMY_ORGANIZATION_POLICY_URL=https://policy.example.com/custom --show-only templates/hub-worker-deployment.yaml >"$render_dir/url.yaml"
test "$(grep -c 'name: TAXONOMY_ORGANIZATION_POLICY_URL$' "$render_dir/url.yaml")" -eq 1
grep -A1 'name: TAXONOMY_ORGANIZATION_POLICY_URL$' "$render_dir/url.yaml" | grep -q 'value: "https://policy.example.com/custom"'
