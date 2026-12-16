#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
chart_dir="$(cd "${script_dir}/.." && pwd)"
render_dir="$(mktemp -d)"
trap 'rm -rf "${render_dir}"' EXIT

common_args=(
  --set formbricks.webappUrl=https://qa.example.com
  --set envoy.enabled=true
  --set envoy.controller.enabled=true
  --set envoyRedis.enabled=true
  --set envoy.formbricks.routes.feedbackRecords=true
)

grep -A2 'name: gateway-helm' "${chart_dir}/Chart.lock" | grep -q 'version: v1.8.4'
test -f "${chart_dir}/charts/gateway-helm-v1.8.4.tgz"
test ! -f "${chart_dir}/charts/gateway-helm-v1.7.1.tgz"

if ! helm lint "${chart_dir}" "${common_args[@]}" > "${render_dir}/lint.log" 2>&1; then
  cat "${render_dir}/lint.log" >&2
  exit 1
fi

helm template qa "${chart_dir}" --include-crds "${common_args[@]}" > "${render_dir}/bundled.yaml"

grep -q 'gateway.networking.k8s.io/bundle-version: v1.5.1' "${render_dir}/bundled.yaml"
grep -q 'name: backendtlspolicies.gateway.networking.k8s.io' "${render_dir}/bundled.yaml"
grep -q 'name: envoyproxies.gateway.envoyproxy.io' "${render_dir}/bundled.yaml"
if grep -q '^kind: ValidatingAdmissionPolicy' "${render_dir}/bundled.yaml"; then
  echo "Cluster-wide safe-upgrade policies must be opt-in" >&2
  exit 1
fi
grep -q 'image: docker.io/envoyproxy/gateway:v1.8.4' "${render_dir}/bundled.yaml"
grep -q '^kind: EnvoyProxy$' "${render_dir}/bundled.yaml"
# Webhook Secret URL paths are logged without the path (ADR 0057); everything else keeps the default log.
grep -q "\"!request.path.contains('/webhook/')\"" "${render_dir}/bundled.yaml"
grep -A6 "\"request.path.contains('/webhook/')\"" "${render_dir}/bundled.yaml" | grep -q 'path: "\[redacted\]"'
if grep -q 'X-ENVOY-ORIGINAL-PATH\|%REQ(:PATH)%' "${render_dir}/bundled.yaml"; then
  echo "The redacted access log must not write the request path" >&2
  exit 1
fi
grep -q '^kind: SecurityPolicy$' "${render_dir}/bundled.yaml"
grep -q 'statusOnError: 503' "${render_dir}/bundled.yaml"

helm template qa "${chart_dir}" --include-crds "${common_args[@]}" \
  --set envoy.crds.gatewayAPI.safeUpgradePolicy.enabled=true > "${render_dir}/safe-policy.yaml"

grep -B1 '^kind: ValidatingAdmissionPolicy$' "${render_dir}/safe-policy.yaml" \
  | grep -q '^apiVersion: admissionregistration.k8s.io/v1$'
grep -B1 '^kind: ValidatingAdmissionPolicyBinding$' "${render_dir}/safe-policy.yaml" \
  | grep -q '^apiVersion: admissionregistration.k8s.io/v1$'

helm template qa "${chart_dir}" "${common_args[@]}" \
  --set envoy.deployment.pod.nodeSelector.formbricks-test=scheduling-path \
  --set 'envoy.deployment.ports[0].name=grpc-custom' \
  --set 'envoy.deployment.ports[0].port=28000' \
  --set 'envoy.deployment.ports[0].targetPort=18000' > "${render_dir}/controller-overrides.yaml"

grep -q 'formbricks-test: scheduling-path' "${render_dir}/controller-overrides.yaml"
grep -A2 'name: grpc-custom' "${render_dir}/controller-overrides.yaml" | grep -q 'port: 28000'
grep -A2 'name: grpc-custom' "${render_dir}/controller-overrides.yaml" | grep -q 'targetPort: 18000'

helm template qa "${chart_dir}" --include-crds "${common_args[@]}" \
  --set envoy.crds.enabled=false > "${render_dir}/platform-crds.yaml"

if grep -q 'name: backendtlspolicies.gateway.networking.k8s.io' "${render_dir}/platform-crds.yaml"; then
  echo "Platform-managed Gateway API CRDs must not be rendered" >&2
  exit 1
fi
if grep -q 'name: envoyproxies.gateway.envoyproxy.io' "${render_dir}/platform-crds.yaml"; then
  echo "Platform-managed Envoy Gateway CRDs must not be rendered" >&2
  exit 1
fi
if grep -q '^kind: ValidatingAdmissionPolicy' "${render_dir}/platform-crds.yaml"; then
  echo "Platform-managed safe-upgrade policies must not be rendered" >&2
  exit 1
fi
grep -q 'image: docker.io/envoyproxy/gateway:v1.8.4' "${render_dir}/platform-crds.yaml"
grep -q '^kind: Gateway$' "${render_dir}/platform-crds.yaml"
grep -q '^kind: SecurityPolicy$' "${render_dir}/platform-crds.yaml"
grep -q 'statusOnError: 503' "${render_dir}/platform-crds.yaml"

helm template qa "${chart_dir}" --include-crds \
  --set formbricks.webappUrl=https://qa.example.com \
  --set envoy.enabled=true \
  --set envoy.controller.enabled=false \
  --set envoy.crds.enabled=false \
  --set envoy.formbricks.gatewayClass.create=false \
  --set envoy.formbricks.gatewayClass.name=platform-envoy \
  --set envoy.formbricks.routes.feedbackRecords=true > "${render_dir}/external-controller.yaml"

if grep -q 'image: docker.io/envoyproxy/gateway:v1.8.4' "${render_dir}/external-controller.yaml"; then
  echo "External-controller mode must not render the bundled controller" >&2
  exit 1
fi
grep -q 'gatewayClassName: platform-envoy' "${render_dir}/external-controller.yaml"
grep -q '^kind: EnvoyProxy$' "${render_dir}/external-controller.yaml"
grep -q '^kind: SecurityPolicy$' "${render_dir}/external-controller.yaml"

# Keep the four published ownership examples renderable as the chart evolves.
for example in bundled platform-gateway-api external-crds shared-controller; do
  helm lint "${chart_dir}" -f "${chart_dir}/examples/envoy/${example}.yaml" >/dev/null
  helm template qa "${chart_dir}" --include-crds \
    -f "${chart_dir}/examples/envoy/${example}.yaml" > "${render_dir}/${example}.yaml"
  grep -q '^kind: Gateway$' "${render_dir}/${example}.yaml"
  grep -q '^kind: BackendTrafficPolicy$' "${render_dir}/${example}.yaml"
done

grep -Eq 'name: [a-z0-9-]+\.gateway\.networking\.k8s\.io$' "${render_dir}/bundled.yaml"
grep -Eq 'name: [a-z0-9-]+\.gateway\.envoyproxy\.io$' "${render_dir}/bundled.yaml"
for example in platform-gateway-api external-crds shared-controller; do
  if grep -Eq 'name: [a-z0-9-]+\.(gateway\.networking\.k8s\.io|gateway\.envoyproxy\.io)$' \
    "${render_dir}/${example}.yaml"; then
    echo "External CRD example ${example} unexpectedly renders Envoy CRDs" >&2
    exit 1
  fi
done
for example in bundled platform-gateway-api external-crds; do
  grep -q 'image: docker.io/envoyproxy/gateway:v1.8.4' "${render_dir}/${example}.yaml"
done
if grep -q 'image: docker.io/envoyproxy/gateway:v1.8.4' "${render_dir}/shared-controller.yaml"; then
  echo "Shared-controller example renders a duplicate controller" >&2
  exit 1
fi
grep -q 'gatewayClassName: platform-envoy' "${render_dir}/shared-controller.yaml"

# ENVOY_RATE_LIMITING_ENABLED tells the app a gateway really limits the v1 routes, so it may skip its own
# limiter there. It must not appear without Envoy policies, or the v1 management API is left unlimited.
rate_limit_env() {
  helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com \
    --set envoy.formbricks.ingress.host=api.qa.example.com "$@" | grep -c 'name: ENVOY_RATE_LIMITING_ENABLED' || true
}
test "$(rate_limit_env)" = 0
test "$(rate_limit_env --set envoy.enabled=true)" = 0
test "$(rate_limit_env --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true)" != 0
test "$(rate_limit_env --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true \
  --set envoy.formbricks.policies.v1Management=false)" = 0
test "$(rate_limit_env --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true \
  --set envoy.formbricks.routes.storage=false)" = 0
test "$(rate_limit_env --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true \
  --set envoy.formbricks.policies.v2Client=false)" = 0

# The bundled rate-limit backend is the official Valkey chart: one pod by default, and the image the chart pins.
helm template qa "${chart_dir}" "${common_args[@]}" > "${render_dir}/envoy-redis.yaml"
grep -q 'url: formbricks-envoy-redis:6379' "${render_dir}/envoy-redis.yaml"
grep -A3 '^kind: Deployment$' "${render_dir}/envoy-redis.yaml" | grep -q '^  name: formbricks-envoy-redis$'
# The pins in values.yaml must name the versions the vendored Valkey chart ships.
valkey_chart="$(find "${chart_dir}/charts" -maxdepth 1 -name 'valkey-*.tgz')"
valkey_version="$(helm show chart "${valkey_chart}" | awk '$1 == "appVersion:" { gsub(/"/, "", $2); print $2 }')"
haproxy_version="$(helm show values "${valkey_chart}" | awk '/^haproxy:/ { found = 1 } found && $1 == "tag:" { gsub(/"/, "", $2); print $2; exit }')"
exporter_version="$(helm show values "${valkey_chart}" | awk '/^metrics:/ { found = 1 } found && $1 == "tag:" { gsub(/"/, "", $2); print $2; exit }')"
[[ -n "${valkey_version}" && -n "${haproxy_version}" && -n "${exporter_version}" ]]
grep -Eq "image: docker.io/valkey/valkey:${valkey_version}@sha256:[0-9a-f]{64}\$" "${render_dir}/envoy-redis.yaml"
grep -q 'maxmemory 192mb' "${render_dir}/envoy-redis.yaml"
grep -q 'maxmemory-policy allkeys-lru' "${render_dir}/envoy-redis.yaml"
grep -q 'formbricks-envoy-redis-client: "true"' "${render_dir}/envoy-redis.yaml"
if grep -qi 'bitnami.*redis' "${render_dir}/envoy-redis.yaml"; then
  echo "The bundled Envoy backend must not render Bitnami Redis images" >&2
  exit 1
fi

# Failover: Sentinel moves the master, so Envoy has to dial the HAProxy Service that follows it.
envoy_redis_failover=(
  --set envoyRedis.replica.enabled=true
  --set envoyRedis.sentinel.enabled=true
  --set envoyRedis.sentinel.password=render-only
  --set envoyRedis.haproxy.enabled=true
  --set envoyRedis.persistence.enabled=true
  --set envoyRedis.persistence.size=1Gi
)
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379 \
  > "${render_dir}/envoy-redis-failover.yaml"
grep -A3 '^kind: StatefulSet$' "${render_dir}/envoy-redis-failover.yaml" | grep -q '^  name: formbricks-envoy-redis-sentinel$'
grep -A3 '^kind: Service$' "${render_dir}/envoy-redis-failover.yaml" | grep -q '^  name: formbricks-envoy-redis-haproxy$'
grep -Eq "image: docker.io/haproxy:${haproxy_version}@sha256:[0-9a-f]{64}\$" "${render_dir}/envoy-redis-failover.yaml"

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
expect_render_failure 'envoyRedis.master is a value of the Bitnami Redis chart' \
  --set envoyRedis.master.persistence.size=10Gi
expect_render_failure 'envoyRedis.architecture is a value of the Bitnami Redis chart' \
  --set envoyRedis.architecture=replication
expect_render_failure 'envoyRedis.tls.authClients is a value of the Bitnami Redis chart' \
  --set envoyRedis.tls.authClients=true
expect_render_failure 'envoyRedis.replica.replicaCount is a value of the Bitnami Redis chart' \
  --set envoyRedis.replica.replicaCount=2
expect_render_failure "points at formbricks-envoy-redis-master, the Bitnami Redis chart's Service" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-master:6379
expect_render_failure "points at formbricks-envoy-redis-master, the Bitnami Redis chart's Service" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-master.default.svc.cluster.local:6379
expect_render_failure 'envoyRedis.image.digest is a value of the Bitnami Redis chart' \
  --set envoyRedis.image.digest=sha256:0000
expect_render_failure 'envoyRedis.sentinel.image is a value of the Bitnami Redis chart' \
  --set envoyRedis.sentinel.image.registry=mirror.example.com
expect_render_failure 'envoyRedis.image.repository is bitnamilegacy/redis' \
  --set envoyRedis.image.repository=bitnamilegacy/redis
for legacy_key in kubectl.enabled commonConfiguration rbac.create pdb.create sentinel.masterService \
  replica.resources.limits.memory replica.nodeSelector.pool auth.password auth.existingSecret \
  tls.certFilename metrics.image.tag; do
  expect_render_failure 'is a value of the Bitnami Redis chart' --set "envoyRedis.${legacy_key}=x"
done
for master_url in redis://formbricks-envoy-redis-master:6379 :pw@formbricks-envoy-redis-master:6379 \
  Formbricks-Envoy-Redis-Master:6379; do
  expect_render_failure "the Bitnami Redis chart's Service" \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=${master_url}"
done
expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}"
for replica_url in default:pw@formbricks-envoy-redis:6379 redis://formbricks-envoy-redis:6379 \
  formbricks-envoy-redis-read:6379 formbricks-envoy-redis-headless:6379 \
  formbricks-envoy-redis-0.formbricks-envoy-redis-headless:6379; do
  expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=${replica_url}"
done
envoy_redis_auth=(--set envoyRedis.auth.enabled=true --set envoyRedis.auth.aclUsers.default.permissions='~* +@all'
  --set envoyRedis.auth.aclUsers.default.password=render-only)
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
expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=mymaster\,formbricks-envoy-redis-sentinel:26379'
expect_render_failure 'must read the password with valueFrom.secretKeyRef' "${envoy_redis_auth[@]}" \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH' \
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis'
envoy_redis_auth_env=(
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].name=REDIS_AUTH'
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.name=envoy-redis'
  --set 'envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.container.env[0].valueFrom.secretKeyRef.key=default'
)
expect_render_failure 'must not carry credentials' "${envoy_redis_auth[@]}" "${envoy_redis_auth_env[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=default:render-only@formbricks-envoy-redis:6379
# The host is what follows the last `@` and precedes a path, and every host of a Sentinel-form URL counts.
expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=redis://u:p@w@formbricks-envoy-redis:6379'
expect_render_failure "the Bitnami Redis chart's Service" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=redis://formbricks-envoy-redis-master/0
expect_render_failure "the Bitnami Redis chart's Service" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=mymaster\,formbricks-envoy-redis-master:26379'
# A Service of the same name in another namespace, or a host outside the cluster, is not this backend.
for foreign in formbricks-envoy-redis-master.other.svc.cluster.local:6379 formbricks-envoy-redis.other.svc:6379 \
  formbricks-envoy-redis-master.other:6379 formbricks-envoy-redis.other:6379 \
  formbricks-envoy-redis-prod.cache.example.com:6379; do
  helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" "${envoy_redis_auth[@]}" \
    --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${foreign}" >/dev/null
done
# The backend's Services are in the release's namespace, whatever namespaceOverride says.
expect_render_failure "the Bitnami Redis chart's Service" --namespace prod --set namespaceOverride=elsewhere \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-master.prod.svc:6379
expect_render_failure "the Bitnami Redis chart's Service" --namespace prod \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-master.prod:6379
# A namespace selector is another way in, so the label is not demanded then.
helm template qa "${chart_dir}" "${common_args[@]}" --set envoyRedis.networkPolicy.enabled=true \
  --set 'envoyRedis.networkPolicy.ingressNSMatchLabels.kubernetes\.io/metadata\.name=default' \
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false \
  >/dev/null
# Helm hands a root `global` to every subchart: one set for another dependency is not a Bitnami leftover.
helm template qa "${chart_dir}" "${common_args[@]}" --set global.security.allowInsecureImages=true >/dev/null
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
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_policy[@]}" >"${render_dir}/envoy-redis-policy.yaml"
grep -q '^kind: NetworkPolicy$' "${render_dir}/envoy-redis-policy.yaml"
expect_render_failure 'admits only pods labelled formbricks-envoy-redis-client' "${envoy_redis_policy[@]}" \
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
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
  --set envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false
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
expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis.default.svc:6379
expect_render_failure 'which exists only with envoyRedis.haproxy.enabled=true' \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379

# None of this may reach a release that leaves the bundled backend off.
helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com \
  --set envoyRedis.architecture=replication --set envoyRedis.master.persistence.size=10Gi >/dev/null
expect_render_failure 'When overriding envoyRedis.fullnameOverride' --set envoyRedis.fullnameOverride=other

echo "Envoy Gateway Helm validation passed"
