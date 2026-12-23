#!/usr/bin/env bash
# Shared by envoy-valkey.sh and envoy-valkey-access.sh: the chart fixtures for the bundled Envoy rate-limit
# Valkey and the render-failure helper. Source it; it sets up its own render directory.

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
render_dir="$(mktemp -d)"
trap 'rm -rf "${render_dir}"' EXIT

common_args=(
  --set formbricks.webappUrl=https://qa.example.com
  --set envoy.enabled=true
  --set envoy.controller.enabled=true
  --set envoyRedis.enabled=true
  --set envoy.formbricks.routes.feedbackRecords=true
)

# Failover: Sentinel moves the master, so Envoy has to dial the HAProxy Service that follows it.
envoy_redis_failover=(
  --set envoyRedis.replica.enabled=true
  --set envoyRedis.sentinel.enabled=true
  --set envoyRedis.sentinel.password=render-only
  --set envoyRedis.haproxy.enabled=true
  --set envoyRedis.persistence.enabled=true
  --set envoyRedis.persistence.size=1Gi
)
envoy_redis_auth=(--set envoyRedis.auth.enabled=true --set envoyRedis.auth.aclUsers.default.permissions='~* +@all'
  --set envoyRedis.auth.aclUsers.default.password=render-only)

# Values that would be dropped in silence, or leave Envoy dialling a Service that is gone, fail the render.
expect_render_failure() {
  local message="$1"
  shift
  if helm template qa "${chart_dir}" "${common_args[@]}" "$@" > "${render_dir}/rejected.log" 2>&1; then
    echo "Expected the render to fail with: ${message}" >&2
    exit 1
  fi
  grep -qF "${message}" "${render_dir}/rejected.log"
}
