#!/bin/sh

# Regenerates docs/api-v2-reference/openapi.yml from the API v2 zod-openapi schemas.
# Pass --check to fail when the committed spec is stale without writing it.

set -eu

# Get script directory and compute project root
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../../../.." && pwd)"
APPS_WEB_DIR="$PROJECT_ROOT/apps/web"
SPEC_FILE="$PROJECT_ROOT/docs/api-v2-reference/openapi.yml"

check=0
if [ "$#" -gt 1 ]; then
  check=2
elif [ "$#" -eq 1 ]; then
  case "$1" in
    --check) check=1 ;;
    *) check=2 ;;
  esac
fi
if [ "$check" -eq 2 ]; then
  echo "Usage: $0 [--check]" >&2
  exit 2
fi

mkdir -p "$APPS_WEB_DIR/dist"
work_dir="$(mktemp -d "$APPS_WEB_DIR/dist/formbricks-openapi-v2.XXXXXX")"
lock_file="$APPS_WEB_DIR/dist/formbricks-openapi-prisma.lock"
shlock_acquired=0
cleanup() {
  rm -rf "$work_dir"
  if [ "$shlock_acquired" -eq 1 ]; then
    rm -f "$lock_file"
  fi
}
trap cleanup 0
# Exit as sh reports a signal death (128 + signal), so the EXIT trap still cleans up.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
openapi_document="$work_dir/openapi-document.yml"
generated="$work_dir/openapi.yml"

DATABASE_ENUMS="$PROJECT_ROOT/packages/database/generated/prisma/enums.ts"
enums_are_fresh() {
  [ -f "$DATABASE_ENUMS" ] &&
    [ -z "$(find "$PROJECT_ROOT/packages/database/schema" -type f -name '*.prisma' -newer "$DATABASE_ENUMS" -print)" ]
}
generate_prisma_enums() {
  (
    cd "$PROJECT_ROOT/packages/database"
    DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/formbricks}" pnpm generate
  )
}
if ! enums_are_fresh; then
  if command -v flock >/dev/null 2>&1; then
    (
      exec 9>"$lock_file"
      flock -x 9
      # Another run may have refreshed the enums while this one waited for the lock.
      if ! enums_are_fresh; then
        echo "Generating Prisma enums used by the database zod schemas..."
        generate_prisma_enums
      fi
    )
  elif command -v shlock >/dev/null 2>&1; then
    while ! shlock -f "$lock_file" -p $$ >/dev/null 2>&1; do
      sleep 1
    done
    shlock_acquired=1
    if ! enums_are_fresh; then
      echo "Generating Prisma enums used by the database zod schemas..."
      generate_prisma_enums
    fi
    # Release it now, as the flock and Perl branches do, so a concurrent run need not wait for this build.
    shlock_acquired=0
    rm -f "$lock_file"
  elif command -v perl >/dev/null 2>&1; then
    (
      cd "$PROJECT_ROOT/packages/database"
      DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/formbricks}" perl -e '
        use Fcntl qw(:flock);
        my $lock = shift @ARGV;
        my $enums = "generated/prisma/enums.ts";
        my $fresh = sub {
          return 0 unless -f $enums;
          open(my $find, "-|", "find", "schema", "-type", "f", "-name", "*.prisma", "-newer", $enums)
            or return 0;
          my $out = do { local $/; <$find> };
          close($find);
          return !(defined $out && length $out);
        };
        open(my $fh, ">>", $lock) or die "cannot open $lock: $!";
        flock($fh, LOCK_EX) or die "cannot lock $lock: $!";
        if (!$fresh->()) {
          print "Generating Prisma enums used by the database zod schemas...\n";
          system(@ARGV);
          # A child killed by a signal has a zero exit code; report it the way sh does (128 + signal).
          exit($? == -1 ? 127 : ($? & 127) ? 128 + ($? & 127) : $? >> 8) if $?;
        }
      ' "$lock_file" pnpm generate
    )
  else
    echo "Generating Prisma enums used by the database zod schemas..."
    generate_prisma_enums
  fi
fi

build_dir="$work_dir/build"
echo "Building OpenAPI document generator..."
(
  cd "$APPS_WEB_DIR"
  pnpm exec vite build --config scripts/openapi/vite.config.ts --outDir "$build_dir" --emptyOutDir
)

echo "Generating OpenAPI YAML..."
(
  cd "$APPS_WEB_DIR"
  pnpm exec node "$build_dir/openapi-document.mjs"
) > "$openapi_document"

# The client API paths live outside the zod-openapi document and are merged in here.
(
  cd "$APPS_WEB_DIR"
  pnpm exec tsx scripts/openapi/merge-client-endpoints.ts
) < "$openapi_document" > "$generated"

if [ "$check" -eq 1 ]; then
  pnpm exec node "$APPS_WEB_DIR/scripts/openapi/check-spec.mjs" "$SPEC_FILE" "$generated"
else
  # Write only after generation succeeds so a failure cannot truncate the committed spec.
  cat "$generated" > "$SPEC_FILE"
  echo "OpenAPI documentation generated successfully at docs/api-v2-reference/openapi.yml"
fi
