#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
set -euo pipefail

source "$RUNNER_TEMP/formbricks-ci/ci-network.sh"
ci_pull_image rustfs/rustfs:1.0.0-rc.2@sha256:7d6d361c49c08d427250fb59aae5d78df83d644c3405d9ccf4b21cda0b0692d0

# Start RustFS server in background
docker run -d \
  --name rustfs-server \
  -p 9000:9000 \
  -p 9001:9001 \
  -e RUSTFS_ACCESS_KEY=devrustfs \
  -e RUSTFS_SECRET_KEY=devrustfs123 \
  -e RUSTFS_ADDRESS=:9000 \
  -e RUSTFS_CONSOLE_ENABLE=true \
  -e RUSTFS_CONSOLE_ADDRESS=:9001 \
  rustfs/rustfs:1.0.0-rc.2@sha256:7d6d361c49c08d427250fb59aae5d78df83d644c3405d9ccf4b21cda0b0692d0 \
  /data

echo "RustFS server started"

