#!/usr/bin/env bash
# Extracted CI step; runs from the repository root.
set -eo pipefail
set -euo pipefail
if [[ -z "${TAXONOMY_E2E_READ_TOKEN:-}" ]]; then
  echo "::error::Configure TAXONOMY_E2E_READ_TOKEN with read-only Contents access to formbricks/taxonomy."
  exit 1
fi
mkdir -p "$RUNNER_TEMP/topics-services"
for repository in hub taxonomy; do
  git init "$RUNNER_TEMP/topics-services/$repository"
  git -C "$RUNNER_TEMP/topics-services/$repository" remote add origin "https://github.com/formbricks/$repository.git"
done
git -C "$RUNNER_TEMP/topics-services/hub" fetch --depth=1 origin 7e5dc6879ed3cea37c7189dee35bd8bafaa680a5
git -C "$RUNNER_TEMP/topics-services/hub" checkout --detach FETCH_HEAD
# Supply the private checkout credential without persisting it in git config or URLs.
askpass=$(mktemp "$RUNNER_TEMP/topics-services/askpass.XXXXXX")
trap 'rm -f "$askpass"' EXIT
cat > "$askpass" <<'ASKPASS'
#!/usr/bin/env bash
case "$1" in
  *Username*) printf '%s\n' x-access-token ;;
  *Password*) printf '%s\n' "$TAXONOMY_E2E_READ_TOKEN" ;;
esac
ASKPASS
chmod 700 "$askpass"
GIT_ASKPASS="$askpass" GIT_TERMINAL_PROMPT=0 git -C "$RUNNER_TEMP/topics-services/taxonomy" fetch --depth=1 origin 31d830b339a2ed7076bd1204f31850306843a74a
git -C "$RUNNER_TEMP/topics-services/taxonomy" checkout --detach FETCH_HEAD
rm -f "$askpass"
trap - EXIT
unset TAXONOMY_E2E_READ_TOKEN
uv sync --frozen --project "$RUNNER_TEMP/topics-services/taxonomy"
go install github.com/pressly/goose/v3/cmd/goose@v3.30.0
go install github.com/riverqueue/river/cmd/river@v0.51.2
python3 scripts/topics-e2e/stack.py \
  --hub "$RUNNER_TEMP/topics-services/hub" \
  --taxonomy "$RUNNER_TEMP/topics-services/taxonomy" \
  --runtime "$RUNNER_TEMP/topics-services/runtime" \
  --database-url postgresql://postgres:postgres@127.0.0.1:5432/postgres \
  > "$RUNNER_TEMP/topics-services/supervisor.log" 2>&1 &
stack_pid=$!
echo "$stack_pid" > "$RUNNER_TEMP/topics-services/supervisor.pid"
for attempt in {1..300}; do
  if ! kill -0 "$stack_pid" 2>/dev/null; then
    cat "$RUNNER_TEMP/topics-services/supervisor.log"
    cat "$RUNNER_TEMP/topics-services/runtime/setup.log"
    exit 1
  fi
  if test -f "$RUNNER_TEMP/topics-services/runtime/ready.json"; then
    cat "$RUNNER_TEMP/topics-services/runtime/app.env" >> "$GITHUB_ENV"
    cat "$RUNNER_TEMP/topics-services/runtime/app.env" >> .env
    exit 0
  fi
  sleep 1
done
echo "::error::Topics services did not become ready"
exit 1

