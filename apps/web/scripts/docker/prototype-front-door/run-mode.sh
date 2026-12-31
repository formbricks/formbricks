#!/bin/bash
# PROTOTYPE (ENG-8638): start one serving mode against isolated stack <name>, run checks + bench, stop it.
#   run-mode.sh <stack> <direct|socket|port|plain-direct|plain-port> <out-dir>     (run from apps/web after next build)
set -u
stack="$1" mode="$2" out="$3"; here="$(cd "$(dirname "$0")" && pwd)"; web="$(cd "$here/../../.." && pwd)"
source "$here/stack-env.sh" "$stack"
mkdir -p "$out"; cd "$web/.next/standalone"
case "$mode" in
  direct)       exec node apps/web/online-server.js ;;
  plain-direct) exec node apps/web/server.js ;;
  socket)       exec env FRONT_DOOR_SOCKET=/tmp/fb-next-proto.sock node "$here/front-door.mjs" ;;
  port)         exec env FRONT_DOOR_UPSTREAM=port node "$here/front-door.mjs" ;;
  plain-port)   exec env FRONT_DOOR_UPSTREAM=port FRONT_DOOR_NEXT_ENTRY=apps/web/server.js node "$here/front-door.mjs" ;;
esac > "$out/$mode.server.log" 2>&1 &
pid=$!
for _ in $(seq 1 240); do curl -fs -o /dev/null "http://127.0.0.1:$PORT${BASE_PATH:-}/health" && break; sleep 0.5; done
base="http://127.0.0.1:$PORT"
if [ "${CHECKS:-1}" = 1 ]; then
  BASE="$base" CREDS="$HOME/.local/state/formbricks-isolated-stack/$stack/credentials" SLOW="${SLOW:-}" node "$here/checks.mjs" > "$out/$mode.checks.json" 2> "$out/$mode.checks.err"
fi
if [ "${BENCH:-1}" = 1 ]; then
  asset="$(curl -s "$base${BASE_PATH:-}/auth/login" | grep -o '/_next/static/[^"]*\.js' | head -1)"
  for round in 1 2 3; do
    node "$here/bench.mjs" "$base/api/prototype-front-door/echo" 4000 16
    node "$here/bench.mjs" "$base/auth/login" 1500 16
    node "$here/bench.mjs" "$base$asset" 4000 16
  done > "$out/$mode.bench.jsonl"
  ps -o rss=,command= -p "$pid" $(pgrep -P "$pid") | awk '{printf "%d MB %s %s\n", $1/1024, $2, $3}' > "$out/$mode.rss.txt"
fi
t=$(date +%s); kill -TERM "$pid"; wait "$pid"; echo "exit=$? stopMs≈$(( $(date +%s) - t ))s" > "$out/$mode.stop.txt"
