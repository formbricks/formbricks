#!/usr/bin/env bash
# Assertions shared by the chart tests. Source it.

# `set -e` ignores a command negated with `!`, so `! grep -q …` can never fail a test. Absence checks go
# through this instead: it fails when the file is missing or unreadable, or when it contains the pattern.
expect_absent() {
  if [[ ! -r "$2" ]]; then
    echo "Expected $2 to exist before checking it omits: $1" >&2
    exit 1
  fi
  if grep -q -- "$1" "$2"; then
    echo "Expected $(basename "$2") not to contain: $1" >&2
    exit 1
  fi
}
