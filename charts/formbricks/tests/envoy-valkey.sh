#!/usr/bin/env bash

set -euo pipefail

# The bundled Envoy rate-limit backend: the official Valkey chart, its failover setup, and the guards that
# stop a release that still carries the Bitnami Redis chart's values or dials a Service the backend lacks.
# envoy-valkey-access.sh covers auth, the network policy and shortened names; envoy-gateway.sh the gateway.
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/envoy-valkey.sh
source "${script_dir}/lib/envoy-valkey.sh"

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

# Failover renders the Sentinel StatefulSet and the HAProxy Service that follows the master.
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379 \
  > "${render_dir}/envoy-redis-failover.yaml"
grep -A3 '^kind: StatefulSet$' "${render_dir}/envoy-redis-failover.yaml" | grep -q '^  name: formbricks-envoy-redis-sentinel$'
grep -A3 '^kind: Service$' "${render_dir}/envoy-redis-failover.yaml" | grep -q '^  name: formbricks-envoy-redis-haproxy$'
grep -Eq "image: docker.io/haproxy:${haproxy_version}@sha256:[0-9a-f]{64}\$" "${render_dir}/envoy-redis-failover.yaml"

# Bitnami values and Services fail the render.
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
expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=mymaster\,formbricks-envoy-redis-sentinel:26379'
# A list is refused even when its first host is the one Envoy should use.
expect_render_failure 'must name one host of the bundled Valkey' "${envoy_redis_failover[@]}" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379\,formbricks-envoy-redis-sentinel:26379'
helm template qa "${chart_dir}" "${common_args[@]}" \
  --set 'envoy.config.envoyGateway.rateLimit.backend.redis.url=redis://u:p\,w@formbricks-envoy-redis:6379' >/dev/null
# Replicas without Sentinel: pod 0 is the master, and only the plain Service selects it alone.
envoy_redis_replicas=(--set envoyRedis.replica.enabled=true --set envoyRedis.persistence.enabled=true
  --set envoyRedis.persistence.size=1Gi)
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_replicas[@]}" >/dev/null
for replica_url in formbricks-envoy-redis-read:6379 formbricks-envoy-redis-headless:6379; do
  expect_render_failure 'envoyRedis.replica.enabled without Sentinel requires' "${envoy_redis_replicas[@]}" \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=${replica_url}"
done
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
# A namespace may be called `svc`, like the label that follows it in a cluster name.
for svc_url in formbricks-envoy-redis-master.svc:6379 formbricks-envoy-redis-master.svc.svc:6379 \
  formbricks-envoy-redis-master.svc.svc.cluster.local:6379; do
  expect_render_failure "the Bitnami Redis chart's Service" --namespace svc \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=${svc_url}"
done
# An external host may carry the release's namespace as one of its labels.
for external in formbricks-envoy-redis-master.prod.example.com:6379 formbricks-envoy-redis.cache.prod.example.com:6379; do
  helm template qa "${chart_dir}" --namespace prod "${common_args[@]}" "${envoy_redis_failover[@]}" "${envoy_redis_auth[@]}" \
    --set envoy.config.envoyGateway.rateLimit.backend.redis.url="${external}" >/dev/null
done
# Every Service the Valkey chart renders is the bundled backend, and with Sentinel only HAProxy's may pass.
# Read from the render, so a Service that a later chart version adds or renames is caught here.
backend_services="$(helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" \
  --set envoyRedis.metrics.enabled=true \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379 |
  awk '/^kind:/ { service = ($2 == "Service") } service && /^  name: formbricks-envoy-redis/ { print $2 }' | sort -u)"
test "$(wc -l <<<"${backend_services}")" -ge 7
for service in ${backend_services}; do
  if [[ "${service}" == formbricks-envoy-redis-haproxy ]]; then continue; fi
  expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=${service}:6379"
done
# So is a pod behind its headless Service, however far the name is qualified.
for pod_domain in '' .default .default.svc .default.svc.cluster.local; do
  expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
    --set "envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-0.formbricks-envoy-redis-headless${pod_domain}:6379"
done
# A Service of someone else's that only shares the name's beginning is not.
helm template qa "${chart_dir}" "${common_args[@]}" "${envoy_redis_failover[@]}" "${envoy_redis_auth[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-cache:6379 >/dev/null
# A namespace selector is another way in, so the label is not demanded then.
helm template qa "${chart_dir}" "${common_args[@]}" --set envoyRedis.networkPolicy.enabled=true \
  --set 'envoyRedis.networkPolicy.ingressNSMatchLabels.kubernetes\.io/metadata\.name=default' \
  --set-string envoy.config.envoyGateway.provider.kubernetes.rateLimitDeployment.pod.labels.formbricks-envoy-redis-client=false \
  >/dev/null
# Helm hands a root `global` to every subchart: one set for another dependency is not a Bitnami leftover.
helm template qa "${chart_dir}" "${common_args[@]}" --set global.security.allowInsecureImages=true >/dev/null

expect_render_failure 'envoyRedis.sentinel.enabled requires' "${envoy_redis_failover[@]}" \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis.default.svc:6379
expect_render_failure 'which exists only with envoyRedis.haproxy.enabled=true' \
  --set envoy.config.envoyGateway.rateLimit.backend.redis.url=formbricks-envoy-redis-haproxy:6379

# None of this may reach a release that leaves the bundled backend off.
helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com \
  --set envoyRedis.architecture=replication --set envoyRedis.master.persistence.size=10Gi >/dev/null
expect_render_failure 'When overriding envoyRedis.fullnameOverride' --set envoyRedis.fullnameOverride=other

echo "Envoy bundled Valkey Helm validation passed"
