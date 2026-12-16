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

notes="$(render_notes email-verification)"
if ! grep --fixed-strings --quiet "The chart enables email verification by default" <<<"${notes}"; then
  printf '%s\n' "The install notes must describe the default email verification behavior." >&2
  exit 1
fi
grep --fixed-strings --quiet 'EMAIL_VERIFICATION_DISABLED: "1"' <<<"${notes}"
grep --fixed-strings --quiet 'PASSWORD_RESET_DISABLED: "1"' <<<"${notes}"
printf '%s\n' "Email verification install-notes contracts are valid."
