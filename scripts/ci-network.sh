#!/usr/bin/env bash
# Retry downloads only. Never use this around tests, schema writes or Helm lifecycle operations.

ci_pull_image() {
  local image="$1" attempt status
  if docker image inspect "$image" >/dev/null 2>&1; then return 0; fi
  # Local chart/schema checks also use this helper; macOS need not have GNU timeout installed.
  if [[ "${CI:-}" != true ]]; then docker pull "$image"; return; fi
  for attempt in 1 2 3; do
    if timeout --kill-after=10s 120s docker pull "$image"; then return 0; else status=$?; fi
    printf 'Image pull failed (attempt %s/3): %s\n' "$attempt" "$image" >&2
    if (( attempt < 3 )); then sleep "$((attempt * 5))"; fi
  done
  return "$status"
}

ci_download() {
  # Downloads are safe to repeat, including on DNS failures that curl does not retry by default.
  # Keep the checksum verification in each caller; a successful fetch is not a trust check.
  curl --fail --silent --show-error --location --connect-timeout 10 --max-time 30 \
    --retry 6 --retry-all-errors --retry-delay 5 --retry-max-time 180 "$@"
}

ci_configure_apt() {
  local apt_dir="${1:-/etc/apt}"
  # These jobs use disposable Ubuntu runners. Do not cache /usr or dpkg's database: restored
  # package metadata would claim libraries are installed without restoring those libraries.
  sudo tee "${apt_dir}/apt.conf.d/99formbricks-ci" >/dev/null <<'APT'
Acquire::Retries "1";
Acquire::http::Timeout "10";
Acquire::https::Timeout "10";
Acquire::Languages "none";
APT::Update::Error-Mode "any";
DPkg::Lock::Timeout "30";
APT
}

# Matches apt-get itself and any command line that runs it, such as Playwright's
# `sudo -- sh -c "apt-get update&& apt-get install …"`, but not dpkg.
CI_APT_PROCESS_PATTERN='(^|[ /])apt-get( |$)'

ci_stop_stray_apt() {
  # sudo runs Playwright's apt chain in a session of its own and passes the caller's `timeout` signal on
  # only to the shell, so apt-get outlives Playwright and keeps the dpkg lock (ENG-7557). Stop the shell
  # too: if `timeout --kill-after` kills sudo before it relays, the shell lives on and would start
  # `apt-get install` once `apt-get update` ends. On these disposable runners nothing else runs apt-get
  # beside this setup. A dpkg that apt-get had started may still be running; ci_wait_for_dpkg_lock
  # waits for it.
  sudo pkill -TERM -f -- "$CI_APT_PROCESS_PATTERN" || true
}

ci_wait_for_dpkg_lock() {
  local seconds="$1" dpkg_dir="${2:-/var/lib/dpkg}"
  # apt holds lock-frontend and hands dpkg the run, and dpkg then takes lock itself, which outlives an
  # apt-get stopped mid-install. Take both with the same fcntl locks, in apt's order and holding
  # lock-frontend while waiting for lock so no apt-get can slip in between, then exit to release them:
  # that proves neither apt nor dpkg still runs. `timeout` bounds the whole wait.
  if ! timeout --kill-after=5s "${seconds}s" sudo python3 -c '
import fcntl, os, sys
held = []
for name in ("lock-frontend", "lock"):
    held.append(open(os.path.join(sys.argv[1], name), "a"))
    fcntl.lockf(held[-1], fcntl.LOCK_EX)
' "$dpkg_dir"; then
    echo "::error::The dpkg locks in ${dpkg_dir} were still held after ${seconds}s." >&2
    return 1
  fi
}

ci_use_fallback_apt_mirror() {
  local apt_dir="${1:-/etc/apt}" architecture
  # Handle both legacy .list and deb822 .sources files. Only Ubuntu archive, security and ports hosts
  # change; GitHub's and Blacksmith's Ubuntu mirror+file sources also become a direct fallback URL.
  # Package signatures, suites and third-party repositories remain as configured. The archive serves
  # amd64 and i386 only, so other architectures (the arm64 release smoke jobs) still use Ubuntu Ports.
  architecture="$(dpkg --print-architecture)"
  sudo python3 - "$apt_dir" "$architecture" <<'PY'
from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
mirror_files = r'|mirror\+file:/etc/apt/(?:apt|blacksmith-ubuntu)-mirrors\.txt(?=\s|$)'
if sys.argv[2] in ('amd64', 'i386'):
    ubuntu = r'https?://(?:[\w.-]+\.)?archive\.ubuntu\.com/ubuntu\b|https?://security\.ubuntu\.com/ubuntu\b'
    # GitHub's mirror list already includes Azure, archive and security. Use a separate
    # Ubuntu mirror so a stalled host cannot take both install attempts (ENG-8418).
    fallback = 'https://mirrors.edge.kernel.org/ubuntu'
else:
    ubuntu = r'https?://(?:[\w.-]+\.)?ports\.ubuntu\.com/ubuntu-ports\b'
    fallback = 'https://azure.ports.ubuntu.com/ubuntu-ports'
rewritten = 0
for path in [root / 'sources.list', *root.glob('sources.list.d/*.list'), *root.glob('sources.list.d/*.sources')]:
    if path.is_file():
        original = path.read_text()
        updated, count = re.subn(ubuntu + mirror_files, fallback, original)
        rewritten += count
        if updated != original:
            path.write_text(updated)
# A runner image that names its Ubuntu mirror differently would otherwise retry the same stalled mirror
# silently; say so where the failure will show.
if rewritten == 0:
    print('::warning::No Ubuntu apt source matched the fallback-mirror rewrite; the retry uses the same mirrors.')
PY
}
