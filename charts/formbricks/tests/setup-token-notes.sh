#!/usr/bin/env bash
set -euo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
readonly COMMON_ARGS=(--set formbricks.webappUrl=https://qa.example.com)

temp_dir="$(mktemp -d)"
trap 'rm -rf "${temp_dir}"' EXIT

# shellcheck source=lib/notes.sh
source "${SCRIPT_DIR}/lib/notes.sh"
build_notes_chart "${temp_dir}"

notes="$(render_notes setup-token)"
if ! grep --extended-regexp --quiet 'kubectl logs deployment/[a-z-]+ -n [a-z-]+ \| grep setup_token' <<<"${notes}"; then
  printf '%s\n' "The install notes must show how to read the setup token." >&2
  exit 1
fi
printf '%s\n' "Setup token install-notes contracts are valid."
