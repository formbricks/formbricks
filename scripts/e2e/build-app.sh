#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
set -euo pipefail

PW_INSTALL_PID=""

emit_install_log() {
  echo "--- playwright install output ---"
  cat /tmp/playwright-install.log 2>/dev/null || echo "(no output captured)"
  echo "--- end playwright install output ---"
}

# If `pnpm build` fails, `set -e` leaves the step before the reaping block at the
# bottom — stranding the installer and discarding its log, which is exactly the
# diagnostic this step exists to preserve. The trap reaps the child and emits the
# log on every exit path; the happy path clears PW_INSTALL_PID once it has done
# both itself, so this never runs twice.
on_exit() {
  local status=$?
  if [[ -n "${PW_INSTALL_PID}" ]]; then
    kill "${PW_INSTALL_PID}" 2>/dev/null || true
    wait "${PW_INSTALL_PID}" 2>/dev/null || true
    emit_install_log
  fi
  return "${status}"
}
trap on_exit EXIT

# Install Playwright browsers + OS deps concurrently with the Next.js build.
# Both are largely I/O-bound, so overlapping them shaves the browser-install
# time (~1-2 min) off the critical path.
#
# Chromium runs the full suite; Firefox also runs the SDK's strict-CSP journey.
# `ffmpeg` is a separate download required for failure videos. WebKit is not enabled.
#
# The shared installer bounds apt separately and falls back to another Ubuntu mirror.
# Keep the total 420s budget and print its log even when the build fails.
(timeout --kill-after=10s 420 bash "$RUNNER_TEMP/formbricks-ci/install-playwright-ci.sh" chromium firefox ffmpeg \
  > /tmp/playwright-install.log 2>&1) &
PW_INSTALL_PID=$!

pnpm build --filter=@formbricks/web...

if [[ -n "${PW_INSTALL_PID}" ]]; then
  # `wait` yields the background subshell's exit status. Capture it via `|| rc=$?`
  # rather than a temp file: under `set -e` the subshell dies the moment the
  # install fails, so anything appended after the install inside it never runs.
  pw_rc=0
  wait "${PW_INSTALL_PID}" || pw_rc=$?
  PW_INSTALL_PID=""  # reaped — keep the EXIT trap from re-reporting it

  emit_install_log

  if [[ "${pw_rc}" == "124" ]]; then
    echo "::error::playwright install exceeded its 420s budget (apt mirror stall?). See the install output above."
    exit 1
  fi
  if [[ "${pw_rc}" != "0" ]]; then
    echo "::error::playwright install failed with exit code ${pw_rc}. See the install output above."
    exit 1
  fi
fi

