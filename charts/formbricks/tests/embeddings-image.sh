#!/usr/bin/env bash
# The bundled TEI image is pinned to its tested digest only while it is the chart's default image.

set -euo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
readonly tested_digest='sha256:65757d88b73e0a897d63716e4069116e90789b3dd7524dab420133f175e3718f'
readonly custom_digest='sha256:1111111111111111111111111111111111111111111111111111111111111111'
readonly default_repository='ghcr.io/huggingface/text-embeddings-inference'

render_dir="$(mktemp -d)"
trap 'rm -rf "${render_dir}"' EXIT

render_embeddings() {
  helm template image-regression "${CHART_DIR}" \
    --set formbricks.webappUrl=https://qa.example.com \
    --set hub.embeddings.enabled=true \
    --set hub.embeddings.background.enabled=true \
    "$@" \
    --show-only templates/hub-embeddings-deployment.yaml \
    --show-only templates/hub-embeddings-background-statefulset.yaml
}

# Both TEI workloads must render an image, and the same one.
expect_image() {
  local want="$1" got
  shift
  got="$(render_embeddings "$@" | sed -n 's/^ *image: //p')"
  if [[ "${got}" != "\"${want}\""$'\n'"\"${want}\"" ]]; then
    printf 'embeddings image: want "%s" on both workloads, got %s (args: %s)\n' "${want}" "${got}" "$*" >&2
    exit 1
  fi
}

expect_render_failure() {
  local pattern="$1"
  shift
  if render_embeddings "$@" >"${render_dir}/failure.txt" 2>&1; then
    printf 'embeddings image: expected the render to fail (args: %s)\n' "$*" >&2
    exit 1
  fi
  if ! grep -qF -- "${pattern}" "${render_dir}/failure.txt"; then
    printf 'embeddings image: render failed for the wrong reason (args: %s):\n' "$*" >&2
    cat "${render_dir}/failure.txt" >&2
    exit 1
  fi
}

expect_image "${default_repository}:cpu-1.10@${tested_digest}"
# A repository-only override (a pre-baked image) must not inherit the upstream digest.
expect_image 'registry.example/tei:cpu-1.10' --set-string hub.embeddings.image.repository=registry.example/tei
expect_image "${default_repository}:cpu-1.11" --set-string hub.embeddings.image.tag=cpu-1.11
# --set coerces all-digit and boolean values; they must still render as the operator typed them.
expect_image 'registry.example/tei:20251201' \
  --set-string hub.embeddings.image.repository=registry.example/tei \
  --set hub.embeddings.image.tag=20251201
expect_image "${default_repository}:true" --set hub.embeddings.image.tag=true
expect_image 'registry.example/tei:baked' \
  --set-string hub.embeddings.image.repository=registry.example/tei \
  --set-string hub.embeddings.image.tag=baked
expect_image "registry.example/tei:baked@${custom_digest}" \
  --set-string hub.embeddings.image.repository=registry.example/tei \
  --set-string hub.embeddings.image.tag=baked \
  --set-string hub.embeddings.image.digest="${custom_digest}"
expect_image "${default_repository}:cpu-1.10@${custom_digest}" \
  --set-string hub.embeddings.image.digest="${custom_digest}"
# A digest may also sit in the tag, as long as it is well formed.
expect_image "registry.example/tei:baked@${custom_digest}" \
  --set-string hub.embeddings.image.repository=registry.example/tei \
  --set-string hub.embeddings.image.tag="baked@${custom_digest}"

for bad in latest 123 0 false 'sha256:ABC' "${custom_digest}0"; do
  expect_render_failure 'hub.embeddings.image.digest must look like' --set hub.embeddings.image.digest="${bad}"
done
for bad in cpu-1.10@sha256:BAD cpu-1.10@latest "@${custom_digest}" "cpu-1.10@${custom_digest}0"; do
  expect_render_failure 'a digest in hub.embeddings.image.tag must look like' \
    --set-string hub.embeddings.image.tag="${bad}"
done
expect_render_failure 'not both' \
  --set-string hub.embeddings.image.tag="cpu-1.10@${custom_digest}" \
  --set-string hub.embeddings.image.digest="${custom_digest}"
# A values file (or --set-json) turns an unquoted number into a float (20251201 -> 2.0251201e+07, 1.10 -> 1.1).
for unquoted in 20251201 1.10; do
  printf 'hub:\n  embeddings:\n    image:\n      tag: %s\n' "${unquoted}" >"${render_dir}/numeric-tag.yaml"
  expect_render_failure 'quote hub.embeddings.image.tag: it was parsed as a number' -f "${render_dir}/numeric-tag.yaml"
done
expect_render_failure 'quote hub.embeddings.image.tag: it was parsed as a number' --set-json hub.embeddings.image.tag=1.10
expect_render_failure 'hub.embeddings.image.repository is required' --set-string hub.embeddings.image.repository=
expect_render_failure 'hub.embeddings.image.tag is required' --set-string hub.embeddings.image.tag=

echo 'Embeddings image pinning passes'
