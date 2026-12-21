#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/lib/assertions.sh"
render_dir="$(mktemp -d)"
trap 'rm -rf "$render_dir"' EXIT

render() {
  helm template qa "$script_dir/.." \
    --set formbricks.webappUrl=https://qa.example.com \
    --api-versions monitoring.coreos.com/v1 "$@"
}

render > "$render_dir/default.yaml"
expect_absent '^kind: ServiceMonitor$' "$render_dir/default.yaml"
expect_absent 'name: PROMETHEUS_ENABLED' "$render_dir/default.yaml"

render --set-string deployment.env.PROMETHEUS_ENABLED=0 > "$render_dir/disabled.yaml"
expect_absent '^kind: ServiceMonitor$' "$render_dir/disabled.yaml"

render --set deployment.env.PROMETHEUS_ENABLED.valueFrom.configMapKeyRef.name=monitoring \
  --set deployment.env.PROMETHEUS_ENABLED.valueFrom.configMapKeyRef.key=enabled > "$render_dir/indirect.yaml"
expect_absent '^kind: ServiceMonitor$' "$render_dir/indirect.yaml"

render --set-string deployment.env.PROMETHEUS_ENABLED=1 \
  --show-only templates/deployment.yaml --show-only templates/servicemonitor.yaml > "$render_dir/enabled.yaml"
grep -A1 'name: PROMETHEUS_ENABLED$' "$render_dir/enabled.yaml" | grep -q 'value: "1"$'
grep -q '^kind: ServiceMonitor$' "$render_dir/enabled.yaml"
grep -q 'port: metrics$' "$render_dir/enabled.yaml"

render --set-string deployment.env.PROMETHEUS_ENABLED=1 --set serviceMonitor.enabled=false > "$render_dir/opt-out.yaml"
expect_absent '^kind: ServiceMonitor$' "$render_dir/opt-out.yaml"

helm template qa "$script_dir/.." --set formbricks.webappUrl=https://qa.example.com \
  --set-string deployment.env.PROMETHEUS_ENABLED=1 > "$render_dir/no-operator.yaml"
expect_absent '^kind: ServiceMonitor$' "$render_dir/no-operator.yaml"
