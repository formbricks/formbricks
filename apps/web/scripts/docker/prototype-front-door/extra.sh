#!/bin/bash
# PROTOTYPE (ENG-8638): lifecycle, domain-split, keep-alive and header-size probes. extra.sh <stack> <direct|socket>
set -u
stack="$1" mode="$2"; here="$(cd "$(dirname "$0")" && pwd)"; web="$(cd "$here/../../.." && pwd)"
source "$here/stack-env.sh" "$stack"; cd "$web/.next/standalone"; B="http://127.0.0.1:$PORT"; log="${TMPDIR:-/tmp}/fd-extra-$mode.log"
start() { # extra env as args
  if [ "$mode" = direct ]; then env "$@" node apps/web/online-server.js > "$log" 2>&1 &
  else env "$@" FRONT_DOOR_SOCKET=/tmp/fb-next-proto.sock node "$here/front-door.mjs" > "$log" 2>&1 & fi
  pid=$!; for _ in $(seq 1 240); do curl -fs -o /dev/null "$B/health" && break; sleep 0.5; done
}
stop() { kill -TERM "$pid" 2>/dev/null; wait "$pid"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

echo "## [$mode] KEEP_ALIVE_TIMEOUT=65000, PUBLIC_URL split"
start KEEP_ALIVE_TIMEOUT=65000 PUBLIC_URL=http://public.localhost:$PORT
echo "keep-alive header: $(curl -sI "$B/health" | grep -i '^keep-alive' | tr -d '\r')"
echo "idle rss: $(ps -o rss= -p "$pid" | awk '{printf "%d MB", $1/1024}')"
for h in "127.0.0.1:$PORT" "public.localhost:$PORT" "PUBLIC.localhost:$PORT" "public.localhost"; do
  echo "Host=$h  /auth/login=$(code -H "Host: $h" "$B/auth/login") /health=$(code -H "Host: $h" "$B/health") /s/x=$(code -H "Host: $h" "$B/s/x") /api/v1/management/me=$(code -H "Host: $h" "$B/api/v1/management/me")"
done
echo "early 413 (declared 17 MB, no body sent): $(printf 'POST /ingest/e HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 17825792\r\nConnection: close\r\n\r\n' | nc -w 2 127.0.0.1 "$PORT" | head -1 | tr -d '\r')"
echo "chunked ingest 411: $(code -X POST -H 'Transfer-Encoding: chunked' -d '{}' "$B/ingest/e")"
echo "header sweep (x-pad bytes -> status):$(for n in 16200 16260 16280 16300 16320 16340; do printf ' %s=%s' $n "$(code -H "x-pad: $(head -c $n /dev/zero | tr '\0' a)" "$B/health/ready")"; done)"
echo "SSE with 6 s gaps (longer than the 5 s upstream keep-alive): $(curl -s -m 30 "$B/api/prototype-front-door/sse?n=3&ms=6000" | grep -c data) of 3 events"
echo "c=1 latency: $(node "$here/bench.mjs" "$B/favicon.ico" 3000 1) $(node "$here/bench.mjs" "$B/api/prototype-front-door/echo" 1500 1)"

echo "## [$mode] SIGTERM with a 4 s response in flight"
( curl -s -m 20 "$B/api/prototype-front-door/sse?n=20&ms=200" | grep -c data > "$log.inflight"; echo "curl_exit=$?" >> "$log.inflight" ) &
sleep 1; t=$(python3 -c 'import time;print(time.time())'); kill -TERM "$pid"; sleep 0.3
echo "new request during drain: $(code -m 3 "$B/health/ready") (000 = connection refused)"
wait "$pid"; echo "exit=$? after $(python3 -c "import time;print(round(time.time()-$t,1))") s; in-flight got $(tr '\n' ' ' < "$log.inflight")of 20 events"
grep -h frontDoor "$log" | tail -3

if [ "$mode" = socket ]; then
  echo "## [socket] Next crashes (kill -9 child) with a response in flight"
  start
  ( curl -s -m 20 "$B/api/prototype-front-door/sse?n=20&ms=200" | grep -c data > "$log.inflight"; echo "curl_exit=$?" >> "$log.inflight" ) &
  sleep 1; pkill -9 -P "$pid"; wait "$pid"; echo "front door exit=$?; in-flight client: $(tr '\n' ' ' < "$log.inflight")"; sleep 0.5
  echo "port after crash: $(code -m 2 "$B/health")"; grep -h frontDoor "$log" | tail -2
  echo "## [socket] front door killed (kill -9 parent): does Next survive as an orphan?"
  start; child=$(pgrep -P "$pid"); kill -9 "$pid"; sleep 2
  if kill -0 "$child" 2>/dev/null; then echo "ORPHAN: Next pid $child still alive after the front door was SIGKILLed"; kill -TERM "$child"; else echo "Next exited with its parent"; fi
fi
