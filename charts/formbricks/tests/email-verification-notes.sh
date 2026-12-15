#!/usr/bin/env bash
# ENG-8215: the chart never sets EMAIL_VERIFICATION_DISABLED, so email verification is on and a fresh install
# without SMTP leaves the first administrator unable to confirm their address. The install notes must say so
# and show how to turn it off, unless deployment.env already sets it to "1", and must not claim it is off.

set -euo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
readonly COMMON_ARGS=(--set formbricks.webappUrl=https://qa.example.com)
readonly GUIDANCE='Without SMTP the first administrator is stuck at "Please confirm your email address".'
readonly DISABLED='Off: deployment.env.EMAIL_VERIFICATION_DISABLED is "1"'
readonly PASSWORD_RESET='Without SMTP, set deployment.env.PASSWORD_RESET_DISABLED: "1" too.'

temp_dir="$(mktemp -d)"
trap 'rm -rf "${temp_dir}"' EXIT

# shellcheck source=lib/notes.sh
source "${SCRIPT_DIR}/lib/notes.sh"
build_notes_chart "${temp_dir}"

notes_for() {
  local case_name="$1"
  shift
  local notes
  if ! notes="$(render_notes email-verification "$@")"; then
    printf '%s\n' "Install notes failed to render: ${case_name}." >&2
    exit 1
  fi
  printf '%s\n' "${notes}"
}

expect_line() {
  local case_name="$1"
  local expected="$2"
  local unexpected="$3"
  shift 3
  local notes
  notes="$(notes_for "${case_name}" "$@")"
  if ! grep --fixed-strings "${expected}" <<<"${notes}" >/dev/null; then
    printf '%s\n' "Install notes must say '${expected}': ${case_name}." >&2
    exit 1
  fi
  if grep --fixed-strings "${unexpected}" <<<"${notes}" >/dev/null; then
    printf '%s\n' "Install notes must not say '${unexpected}': ${case_name}." >&2
    exit 1
  fi
  if ! grep --fixed-strings "${PASSWORD_RESET}" <<<"${notes}" >/dev/null; then
    printf '%s\n' "Install notes must explain password reset without SMTP: ${case_name}." >&2
    exit 1
  fi
  if grep --ignore-case "email verification is disabled" <<<"${notes}" >/dev/null; then
    printf '%s\n' "Install notes must not claim the chart disables email verification: ${case_name}." >&2
    exit 1
  fi
}

expect_on() {
  local case_name="$1"
  shift
  expect_line "${case_name}" "${GUIDANCE}" "${DISABLED}" "$@"
}

expect_off() {
  local case_name="$1"
  shift
  expect_line "${case_name}" "${DISABLED}" "${GUIDANCE}" "$@"
}

expect_on "default values"
expect_off "verification disabled (string)" --set-string deployment.env.EMAIL_VERIFICATION_DISABLED=1
# A values file writes `EMAIL_VERIFICATION_DISABLED: 1` as a number.
expect_off "verification disabled (number)" --set deployment.env.EMAIL_VERIFICATION_DISABLED=1
expect_on "verification explicitly enabled" --set-string deployment.env.EMAIL_VERIFICATION_DISABLED=0
expect_on "verification flag from a secret" \
  --set deployment.env.EMAIL_VERIFICATION_DISABLED.valueFrom.secretKeyRef.name=flags \
  --set deployment.env.EMAIL_VERIFICATION_DISABLED.valueFrom.secretKeyRef.key=email-verification

printf '%s\n' "Email verification install-notes contracts are valid."
