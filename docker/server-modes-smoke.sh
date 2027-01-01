#!/usr/bin/env bash
# Runs the image in both server modes (ADR 0130) on one database and checks that split mode behaves
# as single mode does: the same answers to the same requests (server-modes-compat.mjs), a page that
# hydrates in a browser, and the container lifecycle split mode promises.
#
# Usage: server-modes-smoke.sh <image>
# Only isolated disposable databases are used. Never accepts a customer database URL.
set -euo pipefail
image="${1:?image required}"
here="$(dirname "${BASH_SOURCE[0]}")"
prefix="fb-server-modes-$$"
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then
    for name in single split; do
      echo "--- $name mode logs"
      docker logs --tail 100 "$prefix-$name" 2>&1 || true
    done
  fi
  docker rm -fv "$prefix-single" "$prefix-split" "$prefix-pg" "$prefix-redis" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker network create "$prefix" >/dev/null
docker run -d --name "$prefix-pg" --network "$prefix" --network-alias postgres \
  -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=formbricks \
  pgvector/pgvector@sha256:9ae02a756ba16a2d69dd78058e25915e36e189bb36ddf01ceae86390d7ed786a >/dev/null
docker run -d --name "$prefix-redis" --network "$prefix" --network-alias redis \
  valkey/valkey@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd >/dev/null
for attempt in $(seq 1 60); do
  if docker exec "$prefix-pg" pg_isready -U test -d formbricks >/dev/null 2>&1; then break; fi
  if [ "$attempt" -eq 60 ]; then echo "Database did not start" >&2; exit 1; fi
  sleep 1
done

key=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
# start <mode> [docker run arguments...]: the same image and settings, the mode apart.
# PUBLIC_URL turns the domain gate on, so the comparison covers it. The setup token lets the comparison
# create the first administrator for its signed-in requests.
public_host=surveys.localhost
setup_token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
# Each container is told the address it is reached at (WEBAPP_URL), as a real instance is: sign-in checks
# the Origin header against it.
free_port() {
  node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });'
}
start() {
  local mode="$1" port
  shift
  port="$(free_port)"
  docker run -d --name "$prefix-$mode" --network "$prefix" -p "127.0.0.1:$port:3000" \
    -e WEBAPP_URL="http://127.0.0.1:$port" \
    -e DATABASE_URL=postgresql://test:test@postgres:5432/formbricks \
    -e REDIS_URL=redis://redis:6379 -e ENCRYPTION_KEY="$key" -e BETTER_AUTH_SECRET="$key" \
    -e HUB_API_URL=http://127.0.0.1:4000 -e HUB_API_KEY=build-time-placeholder \
    -e CUBEJS_API_URL=http://127.0.0.1:4000 -e CUBEJS_API_SECRET=build-time-placeholder \
    -e AUTHZED_ENABLED=true -e AUTHZED_ENDPOINT=127.0.0.1:50051 \
    -e AUTHZED_TOKEN=startup-test-placeholder -e AUTHZED_SYSTEM_KEY=formbricks \
    -e AUTHZED_CONSISTENCY=fully_consistent \
    -e PUBLIC_URL="http://$public_host" -e SETUP_TOKEN="$setup_token" -e EMAIL_VERIFICATION_DISABLED=1 \
    "$@" "$image" >/dev/null
}
origin_of() { echo "http://127.0.0.1:$(docker port "$prefix-$1" 3000/tcp | sed 's/.*://')"; }
# wait_ready <mode>: until /health/ready answers 200, failing if the container stops first.
wait_ready() {
  local mode="$1" origin
  origin="$(origin_of "$mode")"
  for attempt in $(seq 1 150); do
    if [ "$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 "$origin/health/ready")" = 200 ]; then
      return 0
    fi
    if [ "$(docker inspect --format '{{.State.Running}}' "$prefix-$mode")" != true ] || [ "$attempt" -eq 150 ]; then
      echo "The image did not become ready in $mode mode" >&2
      exit 1
    fi
    sleep 2
  done
}
state() { docker inspect --format "$2" "$prefix-$1"; }

echo "Starting single mode (it migrates the database)"
start single
wait_ready single
echo "Starting split mode with every route group on the API server"
start split -e FORMBRICKS_SERVER_MODE=split -e FORMBRICKS_API_ROUTE_GROUPS=all -e SKIP_STARTUP_MIGRATION=true
wait_ready split

split_logs="$(docker logs "$prefix-split" 2>&1)"
if ! grep -Fq "Starting the API server" <<<"$split_logs"; then
  echo "The split-mode container did not start the API server" >&2
  exit 1
fi
# Next.js is behind the API server on a Unix socket: one process listens on TCP, and it is PID 1.
# Column 2 of /proc/net/tcp is the local address and port in hex, column 4 the state (0A is LISTEN).
# Docker's own DNS resolver listens on 127.0.0.11 (0B00007F) inside every container on a user-defined
# network, so it is left out.
listeners="$(docker exec "$prefix-split" sh -c 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; true' |
  awk '$4 == "0A" && $2 !~ /^0B00007F:/ { print $2 }')"
# Port 3000 is 0BB8.
if [ "$(wc -l <<<"$listeners")" -ne 1 ] || [[ "$listeners" != *:0BB8 ]]; then
  echo "Expected one listening TCP socket in split mode, on port 3000, found: ${listeners:-none}" >&2
  exit 1
fi

echo "Comparing the two modes request by request"
COMPAT_PUBLIC_HOST="$public_host" COMPAT_SETUP_TOKEN="$setup_token" \
  node "$here/server-modes-compat.mjs" "$(origin_of single)" "$(origin_of split)"

echo "Loading a page in a browser through the API server"
docker exec -i "$prefix-pg" psql -U test -d formbricks -v ON_ERROR_STOP=1 -q < "$here/fixtures/image-smoke.sql"
node "$here/smoke-next-browser.mjs" "$(origin_of split)"

echo "SIGTERM: split mode drains and exits 0"
docker stop --time 40 "$prefix-split" >/dev/null
if [ "$(state split '{{.State.ExitCode}}')" != 0 ]; then
  echo "Split mode exited $(state split '{{.State.ExitCode}}') on SIGTERM, expected 0" >&2
  exit 1
fi

echo "Next.js dying stops the container, so the orchestrator restarts it"
docker start "$prefix-split" >/dev/null
wait_ready split
# No pkill in the image: find the Next.js process by its command line.
docker exec "$prefix-split" sh -c '
  for entry in /proc/[0-9]*; do
    if tr "\0" " " < "$entry/cmdline" 2>/dev/null | grep -q "online-server.js"; then kill -9 "${entry#/proc/}"; fi
  done'
for attempt in $(seq 1 40); do
  if [ "$(state split '{{.State.Running}}')" != true ]; then break; fi
  if [ "$attempt" -eq 40 ]; then
    echo "The container kept running after Next.js was killed" >&2
    exit 1
  fi
  sleep 1
done
if [ "$(state split '{{.State.ExitCode}}')" = 0 ]; then
  echo "The container exited 0 after Next.js was killed, expected a failure code" >&2
  exit 1
fi

echo "Both server modes behave the same, and split mode stops as it should"
