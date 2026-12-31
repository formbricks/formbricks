#!/bin/sh
# Starts react-email's preview server on port 3456 (`pnpm --filter @formbricks/email preview`).
#
# react-email's CLI dependencies are removed from the workspace (ADR 0128), so the CLI and its preview UI run
# from a `pnpm dlx` environment, at the react-email version this package renders with. The CLI resolves
# @react-email/ui from its working directory, and the UI's server reads the templates directory relative to
# its own package, so the CLI starts in the UI's package directory and gets --dir relative to it.
#
# dlx resolves outside our lockfile and overrides, so it gets the workspace's release cooldown explicitly,
# read from pnpm-workspace.yaml. Our ws and engine.io pins don't reach it; socket.io's ranges
# (engine.io ~6.6.0, which needs ws ^8.23.0) resolve to the patched versions on their own.
# `email dev` has no host option and listens on every interface: run it on a trusted network.
set -eu
version=$(node -p 'require("./package.json").dependencies["react-email"]')
release_age=$(sed -n 's/^minimumReleaseAge: *\([0-9][0-9]*\) *$/\1/p' ../../pnpm-workspace.yaml)
[ -n "$release_age" ] || { echo "preview.sh: no minimumReleaseAge in pnpm-workspace.yaml" >&2; exit 1; }
emails_dir="$(pwd)/emails"
exec pnpm --config.minimum-release-age="$release_age" \
  --package="react-email@${version}" --package="@react-email/ui@${version}" dlx sh -c '
  set -eu
  cd "$(dirname "$(command -v email)")/../@react-email/ui"
  exec email dev --dir "$(node -p "require(\"node:path\").relative(process.cwd(), process.argv[1])" "$1")" --port 3456
' preview "$emails_dir"
