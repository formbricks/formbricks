#!/usr/bin/env bash

# The restricted Pod Security Standard requires a seccomp profile (ENG-3482). The web Deployment, the
# migration Job and the AuthZed initialization Job take deployment.securityContext at the Pod level, and
# Cube takes cube.containerSecurityContext, so those defaults set RuntimeDefault and an operator can
# still choose another profile.

set -euo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

render() {
  local template="$1"
  shift
  helm template qa "${CHART_DIR}" \
    --set formbricks.webappUrl=https://qa.example.com \
    --show-only "templates/${template}" \
    "$@"
}

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

# Prints the Pod-level securityContext block (the fields under `      securityContext:` in the Pod spec).
pod_security_context() {
  awk '
    /^      securityContext:$/ { inside = 1; next }
    inside && /^        / { print; next }
    inside { exit }
  ' <<<"$1"
}

# Prints the first container-level securityContext block.
container_security_context() {
  awk '
    /^          securityContext:$/ { inside = 1; next }
    inside && /^            / { print; next }
    inside { exit }
  ' <<<"$1"
}

expect_profile() {
  local context="$1" type="$2" indent="$3" message="$4"
  grep -qxF -- "${indent}seccompProfile:" <<<"${context}" || fail "${message}: missing seccompProfile"
  grep -qxF -- "${indent}  type: ${type}" <<<"${context}" || fail "${message}: expected type ${type}"
}

pod_templates=(deployment.yaml migration-job.yaml authzed-initialize-job.yaml)

# Defaults: RuntimeDefault at the Pod level covers the web container and both migration Job containers,
# init containers included.
for template in "${pod_templates[@]}"; do
  context="$(pod_security_context "$(render "${template}")")"
  expect_profile "${context}" RuntimeDefault '        ' "Default Pod securityContext in ${template}"
done

cube_context="$(container_security_context "$(render cube-deployment.yaml)")"
expect_profile "${cube_context}" RuntimeDefault '            ' "Default Cube container securityContext"
grep -qxF '            readOnlyRootFilesystem: true' <<<"${cube_context}" \
  || fail "Cube's other container defaults must stay in place"

# An operator override wins everywhere the default applies.
for template in "${pod_templates[@]}"; do
  context="$(pod_security_context "$(render "${template}" \
    --set deployment.securityContext.seccompProfile.type=Unconfined)")"
  expect_profile "${context}" Unconfined '        ' "Unconfined override in ${template}"
done

localhost_context="$(pod_security_context "$(render deployment.yaml \
  --set deployment.securityContext.seccompProfile.type=Localhost \
  --set deployment.securityContext.seccompProfile.localhostProfile=profiles/formbricks.json)")"
expect_profile "${localhost_context}" Localhost '        ' "Localhost override"
grep -qxF '          localhostProfile: profiles/formbricks.json' <<<"${localhost_context}" \
  || fail "Localhost override: missing localhostProfile"

cube_override="$(container_security_context "$(render cube-deployment.yaml \
  --set cube.containerSecurityContext.seccompProfile.type=Unconfined)")"
expect_profile "${cube_override}" Unconfined '            ' "Cube Unconfined override"

# Setting another Pod field keeps the default profile, because Helm merges the maps.
merged_context="$(pod_security_context "$(render migration-job.yaml --set deployment.securityContext.runAsUser=1001)")"
expect_profile "${merged_context}" RuntimeDefault '        ' "Pod securityContext with runAsUser"
grep -qxF '        runAsUser: 1001' <<<"${merged_context}" || fail "Expected runAsUser to render beside the profile"

# Setting the profile to null removes it, for clusters that manage seccomp outside the chart.
null_render="$(render deployment.yaml --set deployment.securityContext.seccompProfile=null)"
if grep -q 'seccompProfile' <<<"${null_render}"; then
  fail "Expected seccompProfile=null to remove the Pod seccomp profile"
fi

printf '%s\n' 'Seccomp profile checks passed'
