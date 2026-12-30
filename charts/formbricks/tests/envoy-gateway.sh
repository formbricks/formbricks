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

# The per-key limits count the `x-api-key` value as sent, so a new value on every request is never limited
# (ENG-8025). A rule per source IP sits beside them; `formbricks.envoy.sourceIpCeilingRules` says why it has the
# shape checked here.
# Prints "<cidr> <requests> <own-call|joint-call> <headers-off|headers-on> <path>" per such rule.
source_ip_rules() {
  local policy="$1"
  shift
  helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com \
    --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true \
    --show-only templates/envoy-rate-limit-policies.yaml "$@" | awk -v policy="${policy}" '
      function flush() {
        if (cidr != "" && !header) {
          print cidr, requests, (shared && cost ? "own-call" : "joint-call"), (quiet ? "headers-off" : "headers-on"), path
        }
        cidr = path = requests = ""; shared = cost = quiet = header = 0
      }
      /^---/ { flush(); selected = 0 }
      /^  name: / { selected = ($2 ~ policy "-rate-limit$") }
      !selected { next }
      /- clientSelectors:/ { flush() }
      /headers:/ { header = 1 }
      /sourceCIDR:/ { in_cidr = 1 }
      /path:/ { in_path = 1 }
      $1 == "value:" && in_cidr { cidr = $2; in_cidr = 0; next }
      $1 == "value:" && in_path { path = $2; in_path = 0 }
      $1 == "requests:" { requests = $2 }
      $1 == "shared:" && $2 == "true" { shared = 1 }
      $1 == "cost:" { cost = 1 }
      $1 == "xRateLimitHeaders:" && $2 == "\"Off\"" { quiet = 1 }
      END { flush() }'
}
expect_source_ip_rules() {
  local policy="$1" expected="$2" actual
  shift 2
  actual="$(source_ip_rules "${policy}" "$@")"
  if [[ "${actual}" != "${expected}" ]]; then
    printf 'Source-IP rules of %s: expected\n%s\ngot\n%s\n' "${policy}" "${expected}" "${actual}" >&2
    exit 1
  fi
}
expect_source_ip_rules v1-management $'0.0.0.0/0 1000 own-call headers-off /api/v1/management\n::/0 1000 own-call headers-off /api/v1/management'
expect_source_ip_rules v1-webhooks $'0.0.0.0/0 1000 own-call headers-off /api/v1/webhooks\n::/0 1000 own-call headers-off /api/v1/webhooks'
expect_source_ip_rules storage \
  $'0.0.0.0/0 1000 own-call headers-off ^/storage/[^/]+/(public|private)/.+$\n::/0 1000 own-call headers-off ^/storage/[^/]+/(public|private)/.+$'

# Operators can move the ceiling or remove it. A values file, unlike --set, hands Helm a float: 2500000 must not
# print as 2.5e+06.
printf 'envoy: {formbricks: {policies: {apiKeyRoutesPerIpPerMinute: 2500000}}}\n' > "${render_dir}/ceiling.yaml"
expect_source_ip_rules v1-webhooks \
  $'0.0.0.0/0 2500000 own-call headers-off /api/v1/webhooks\n::/0 2500000 own-call headers-off /api/v1/webhooks' \
  -f "${render_dir}/ceiling.yaml"
for policy in v1-management v1-webhooks storage; do
  expect_source_ip_rules "${policy}" '' --set envoy.formbricks.policies.apiKeyRoutesPerIpPerMinute=0
done
# `null` stands for a value that is missing, as after `helm upgrade --reuse-values` from an older chart.
for ceiling in null -1 1.5 many; do
  if helm template qa "${chart_dir}" --set formbricks.webappUrl=https://qa.example.com \
    --set envoy.enabled=true --set envoy.formbricks.policies.enabled=true \
    --set envoy.formbricks.policies.apiKeyRoutesPerIpPerMinute="${ceiling}" > "${render_dir}/ceiling.log" 2>&1; then
    echo "Expected the render to refuse apiKeyRoutesPerIpPerMinute=${ceiling}" >&2
    exit 1
  fi
  grep -qF 'apiKeyRoutesPerIpPerMinute must be a whole number' "${render_dir}/ceiling.log"
done

echo "Envoy Gateway Helm validation passed"
