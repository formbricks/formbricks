#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
set -euo pipefail

source "$RUNNER_TEMP/formbricks-ci/ci-network.sh"
ci_pull_image rustfs/rc:v0.1.36@sha256:ab024bfebee49a750ce886b4c70963ccd9ddaa03f491704a90710641d7a26699

docker run --rm \
  --network host \
  --entrypoint /bin/sh \
  -e RUSTFS_ENDPOINT_URL=http://127.0.0.1:9000 \
  -e RUSTFS_ADMIN_USER=devrustfs \
  -e RUSTFS_ADMIN_PASSWORD=devrustfs123 \
  -e RUSTFS_SERVICE_USER=devrustfs-service \
  -e RUSTFS_SERVICE_PASSWORD=devrustfs-service123 \
  -e RUSTFS_BUCKET_NAME=formbricks-e2e \
  -e RUSTFS_POLICY_NAME=formbricks-e2e-policy \
  -e RUSTFS_CORS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000 \
  -v "$PWD/docker/rustfs-init.sh:/tmp/rustfs-init.sh:ro" \
  rustfs/rc:v0.1.36@sha256:ab024bfebee49a750ce886b4c70963ccd9ddaa03f491704a90710641d7a26699 \
  /tmp/rustfs-init.sh

