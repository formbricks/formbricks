#!/bin/bash
# PROTOTYPE (ENG-8637): cold start, memory and latency of one server on an isolated stack.
#   measure.sh <stack> <label> <port> <dir> <entry>      (run from apps/web; servers must not be running)
# Cold start = spawn to the first answered request (a 401 from the languages route, so the route module,
# the wrapper and Better Auth's session read are loaded). 5 runs. RSS is read with ps after that first
# request (idle) and again after the bench. Rate limiting is off so the bench is not answered with 429.
set -u
stack="$1" label="$2" port="$3" dir="$4" entry="$5"; here="$(cd "$(dirname "$0")" && pwd)"
source "$here/stack-env.sh" "$stack" "$port"; export RATE_LIMITING_DISABLED=1
url="http://127.0.0.1:$port/api/internal/languages?workspaceId=clseedworkspace000000000"
starts=""
for run in 1 2 3 4 5; do
  t0=$(node -e 'console.log(performance.timeOrigin+performance.now())')
  ( cd "$dir" && exec node "$entry" ) >/dev/null 2>&1 & pid=$!
  until [ "$(curl -s -o /dev/null -w '%{http_code}' "$url")" = 401 ]; do sleep 0.02; done
  t1=$(node -e 'console.log(performance.timeOrigin+performance.now())')
  starts="$starts $(node -e "console.log(Math.round($t1-$t0))")"
  [ "$run" = 5 ] || { kill "$pid"; wait "$pid" 2>/dev/null; }
done
sleep 3; idle=$(( $(ps -o rss= -p "$pid") / 1024 ))
bench1=$(node --import tsx "$here/shared/bench.ts" "http://127.0.0.1:$port" 3000 1 | sed 's/^[^ ]* //')
bench10=$(node --import tsx "$here/shared/bench.ts" "http://127.0.0.1:$port" 5000 10 | sed 's/^[^ ]* //')
after=$(( $(ps -o rss= -p "$pid") / 1024 ))
kill "$pid"; wait "$pid" 2>/dev/null
echo "$label coldStartMs=[$starts ] idleRssMB=$idle afterBenchRssMB=$after"
echo "  $bench1"
echo "  $bench10"
