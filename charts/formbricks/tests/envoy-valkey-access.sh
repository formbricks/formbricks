#!/usr/bin/env bash

set -euo pipefail

# The bundled Envoy rate-limit Valkey: auth, the network policy that admits only Envoy's rate-limit pods,
# and the names the Valkey chart shortens for a long fullnameOverride.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/envoy-valkey.sh
source "${script_dir}/lib/envoy-valkey.sh"

expect_render_failure 'envoyRedis.auth.enabled requires a REDIS_AUTH entry' "${envoy_redis_auth[@]}"
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.key=default-password' \
  >/dev/null
expect_render_failure 'must read the password with valueFrom.secretKeyRef' "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].value=render-only'
expect_render_failure 'must read the password with valueFrom.secretKeyRef' "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.configMapKeyRef.name=envoy-redis' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.configMapKeyRef.key=password'
expect_render_failure 'must read the password with valueFrom.secretKeyRef' "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis'
expect_render_failure 'must read the password with valueFrom.secretKeyRef, not optional' "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.key=default' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.optional=true'
envoy_redis_auth_env=(
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH'
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis'
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.key=default'
)
expect_render_failure 'must not carry credentials' "${envoy_redis_auth[@]}" "${envoy_redis_auth_env[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=default:render-only@formbricks-envoy-redis:6379
# Auth with failover: replication, Sentinel and HAProxy sign in as `default`, and every password comes from
# the Secret, none from the values.
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379 \
  --set envoyRedis.auth.enabled=true --set envoyRedis.auth.usersExistingSecret=envoy-redis-users \
  --set envoyRedis.auth.aclUsers.default.permissions='~* &* +@all' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis-users' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.key=default' \
  >"${render_dir}/envoy-redis-auth-failover.yaml"
grep -q 'masteruser default' "${render_dir}/envoy-redis-auth-failover.yaml"
grep -qF 'tcp-check send AUTH\ default\ "${VALKEY_CHECK_PASSWORD}"' "${render_dir}/envoy-redis-auth-failover.yaml"
test "$(grep -c 'name: envoy-redis-users' "${render_dir}/envoy-redis-auth-failover.yaml")" -ge 3
expect_render_failure 'envoyRedis.auth.enabled requires a REDIS_AUTH entry' "${envoy_redis_failover[@]}" "${envoy_redis_auth[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379
# Turning the policy on is enough: the chart's default admits labelled clients only.
envoy_redis_policy=(--set envoyRedis.networkPolicy.enabled=true)
expect_render_failure 'admits only pods labelled formbricks-envoy-redis-client' "${envoy_redis_policy[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-headless:6379 \
  --set-string envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_policy[@]}" >"${render_dir}/envoy-redis-policy.yaml"
grep -q '^kind: NetworkPolicy$' "${render_dir}/envoy-redis-policy.yaml"
expect_render_failure 'admits only pods labelled formbricks-envoy-redis-client' "${envoy_redis_policy[@]}" \
  --set-string envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
# Envoy Gateway reads pod labels as strings: a boolean, which `--set` makes of `true`, would pass a render
# and fail in the controller. It is refused with or without a policy; `--set-string` reaches the ConfigMap quoted.
client_label=envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client
expect_render_failure 'formbricks-envoy-redis-client must be a string, and is a bool' "${envoy_redis_policy[@]}" \
  --set "${client_label}=true"
expect_render_failure 'formbricks-envoy-redis-client must be a string, and is a bool' --set "${client_label}=true"
# Any label of the rate-limit pods, with any backend: Envoy Gateway reads them all the same way.
if helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com --set envoy.enabled=true \
  --set envoy.controller.enabled=true --set envoy.config.envoyGateway.rateLimit.backend.redis.url=redis.example.internal:6379 \
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.team=7 \
  >"${render_dir}/rejected.log" 2>&1; then
  echo "A numeric rate-limit pod label must fail the render" >&2
  exit 1
fi
grep -qF 'pod.labels.team must be a string' "${render_dir}/rejected.log"
# A null `pod`, or labels that are no map, get an answer and not a template error.
helm template qa "${chart_dir}" "${common_args[@]}" \
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod=null >/dev/null
expect_render_failure 'pod.labels must be a map' \
  --set-string envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels=oops
# A null removes the default label: fine without a policy, and with one the policy's own guard answers.
helm template qa "${chart_dir}" "${common_args[@]}" --set "${client_label}=null" >/dev/null
expect_render_failure 'admits only pods labelled formbricks-envoy-redis-client' "${envoy_redis_policy[@]}" \
  --set "${client_label}=null"
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_policy[@]}" --set-string "${client_label}=true" \
  >"${render_dir}/envoy-redis-label-string.yaml"
awk '/^  envoy-gateway.yaml: \|$/{inside=1; next} inside && /^[^ ]/{inside=0} inside' \
  "${render_dir}/envoy-redis-label-string.yaml" | grep -q 'formbricks-envoy-redis-client: "true"$'
# With failover the clients go through HAProxy, which the Valkey chart's policy does not select: the chart
# adds one that admits the same labelled pods, and only with a policy that restricts clients.
envoy_redis_haproxy_url=(--set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379)
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" "${envoy_redis_haproxy_url[@]}" \
  "${envoy_redis_policy[@]}" >"${render_dir}/envoy-redis-failover-policy.yaml"
haproxy_policy="$(awk -v RS='\n---\n' '/kind: NetworkPolicy/ && /name: formbricks-envoy-redis-haproxy\n/' \
  "${render_dir}/envoy-redis-failover-policy.yaml")"
grep -q 'app.kubernetes.io/component: haproxy' <<<"${haproxy_policy}"
grep -q 'formbricks-envoy-redis-client: "true"' <<<"${haproxy_policy}"
if grep -q 'podSelector: {}' <<<"${haproxy_policy}"; then
  echo "The HAProxy NetworkPolicy must not admit every pod" >&2
  exit 1
fi
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" "${envoy_redis_haproxy_url[@]}" \
  --set envoyRedis.networkPolicy.enabled=true --set envoyRedis.networkPolicy.allowExternal=true \
  >"${render_dir}/envoy-redis-failover-open.yaml"
if grep -A3 '^kind: NetworkPolicy$' "${render_dir}/envoy-redis-failover-open.yaml" | grep -q 'name: formbricks-envoy-redis-haproxy$'; then
  echo "The HAProxy NetworkPolicy must follow networkPolicy.allowExternal" >&2
  exit 1
fi
expect_render_failure 'admits only pods labelled formbricks-envoy-redis-client' "${envoy_redis_failover[@]}" \
  "${envoy_redis_haproxy_url[@]}" "${envoy_redis_policy[@]}" \
  --set-string envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
# The Valkey chart shortens the label for a long name; the guard asks for the label the policy admits.
long_name="envoy-redis-$(printf 'a%.0s' {1..45})b"
short_label="${long_name:0:56}-client"
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_policy[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_name}:6379" \
  --set-string "envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.${short_label}=true" \
  >"${render_dir}/envoy-redis-long-name.yaml"
# Envoy Gateway reads pod labels as strings, so the label must reach its configuration quoted.
awk '/^  envoy-gateway.yaml: \|$/{inside=1; next} inside && /^[^ ]/{inside=0} inside' \
  "${render_dir}/envoy-redis-long-name.yaml" | grep -q "${short_label}: \"true\"\$"
expect_render_failure "admits only pods labelled ${short_label}=" "${envoy_redis_policy[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_name}:6379"
# The HAProxy Service's name is shortened too: only the name the chart creates may pass.
long_haproxy="${long_name:0:55}-haproxy"
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_haproxy}:6379" \
  >"${render_dir}/envoy-redis-long-failover.yaml"
grep -A3 '^kind: Service$' "${render_dir}/envoy-redis-long-failover.yaml" | grep -q "^  name: ${long_haproxy}\$"
expect_render_failure "admits only pods labelled ${short_label}=" "${envoy_redis_failover[@]}" "${envoy_redis_policy[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_haproxy}:6379"
expect_render_failure 'envoyRedis.auth.enabled requires a REDIS_AUTH entry' "${envoy_redis_failover[@]}" "${envoy_redis_auth[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_haproxy}:6379"
# So are the backend's other Services, which reach replicas.
long_headless="$(awk '/^kind: Service$/{s=1} s && /^  name: .*-headless$/{print $2; exit}' "${render_dir}/envoy-redis-long-failover.yaml")"
test -n "${long_headless}" && test "${long_headless#"${long_name}"}" = "${long_headless}"
expect_render_failure "use ${long_haproxy}:6379" "${envoy_redis_failover[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_headless}:6379"
# The Sentinel Service is cut shortest, to 43 characters.
expect_render_failure "use ${long_haproxy}:6379" "${envoy_redis_failover[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_name:0:43}-sentinel:26379"
expect_render_failure "use ${long_haproxy}:6379" "${envoy_redis_failover[@]}" \
  --set envoyRedis.fullnameOverride="${long_name}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${long_name}-haproxy:6379"

echo "Envoy bundled Valkey access Helm validation passed"
