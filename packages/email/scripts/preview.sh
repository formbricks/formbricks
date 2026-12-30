#!/bin/sh
# Starts react-email's preview server on port 3456 (`pnpm dev`).
#
# react-email's CLI dependencies are removed from the workspace (ADR 0128), so the CLI and its preview UI run
# from a `pnpm dlx` environment, at the react-email version this package renders with. The CLI resolves
# @react-email/ui from its working directory, and the UI's server reads the templates directory relative to its own
# package, so the CLI starts in the UI's package directory and gets --dir relative to it.
set -eu
version=$(node -p 'require("./package.json").dependencies["react-email"]')
emails_dir="$(pwd)/emails"
# dlx resolves the CLI's dependencies outside our lockfile, so it gets the workspace's release cooldown
# (minimumReleaseAge in pnpm-workspace.yaml) explicitly.
exec pnpm --config.minimum-release-age=2880 \
  --package="react-email@${version}" --package="@react-email/ui@${version}" dlx sh -c '
  cd "$(dirname "$(command -v email)")/../@react-email/ui"
  exec email dev --dir "$(node -p "require(\"node:path\").relative(process.cwd(), process.argv[1])" "$1")" --port 3456
' preview "$emails_dir"
