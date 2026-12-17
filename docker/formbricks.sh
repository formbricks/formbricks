#!/usr/bin/env bash

set -e
legacy_valkey_image="valkey/valkey@sha256:12ba4f45a7c3e1d0f076acd616cb230834e75a77e8516dde382720af32832d6d"
multi_arch_valkey_image="valkey/valkey@sha256:1789cb9924bde095461d6d1f4543deefa5929aaff7808a86f4b8f0f275a60b91"
# v3.6.15 or later: before it, the buffering middleware on the auth routers turned an empty chunked response,
# such as the redirect every OAuth/SSO callback answers with, into a 500 (traefik#11568, ENG-3977).
# docker/traefik-auth-smoke.sh runs this image with the installer's static config and labels.
traefik_image="traefik:v3.6.25"
stable_docker_files_url="https://raw.githubusercontent.com/formbricks/formbricks/stable/docker"
# Where an operator prepares a minor or major upgrade of a Docker or one-click installation.
upgrade_preparation_url="https://formbricks.com/docs/self-hosting/upgrade/prepare#docker-and-one-click"
# Says how to prepare an upgrade from a Compose file whose authzed-ops service lacks the app's environment.
authzed_ops_upgrade_note_url="https://formbricks.com/docs/self-hosting/upgrade/versions/6.3-security-hardening#before-you-upgrade"
migrate_command_upgrade_note_url="https://formbricks.com/docs/self-hosting/upgrade/versions/6.4-runtime#the-formbricks-migrate-service"
# Cube reads its model from these files, bind-mounted out of the installation directory.
bundled_cube_files=("cube/cube.js" "cube/schema/FeedbackRecords.js")
# Resolved here, before install and update change into formbricks/: started as ./formbricks.sh, BASH_SOURCE holds a
# path relative to the directory the operator started it from (ENG-7042). Empty when the script was not read from a
# file, so no template is looked for.
formbricks_script_dir=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  formbricks_script_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi

write_rustfs_init_script() {
  local target_path="${1:-rustfs-init.sh}"
  local template_path="${formbricks_script_dir:+${formbricks_script_dir}/rustfs-init.sh}"

  # A template that is the target itself (formbricks.sh kept inside formbricks/) is the bootstrap installed by the
  # previous release, not a template: write the embedded one instead. Copying it onto itself would also fail, and
  # under set -e that would end an update after the stack is stopped.
  if [ -n "$template_path" ] && [ -f "$template_path" ] && [ ! "$template_path" -ef "$target_path" ]; then
    cp "$template_path" "$target_path"
    chmod 755 "$target_path"
    return
  fi

  cat >"$target_path" << 'RUSTFS_SCRIPT_EOF'
#!/bin/sh
# Shared RustFS bootstrap script.
# Used directly by docker-compose.dev.yml for local development and used as the
# source template for the generated rustfs-init.sh in docker/formbricks.sh for
# one-click/self-hosted installs. packages/storage/src/rustfs-init-bootstrap.test.ts
# also validates that the generated script stays in sync with this file.
set -e

rustfs_endpoint_url="${RUSTFS_ENDPOINT_URL:-http://rustfs:9000}"

echo '⏳ Waiting for RustFS to be ready...'
attempts=0
max_attempts=30
until rc alias set rustfs "$rustfs_endpoint_url" "$RUSTFS_ADMIN_USER" "$RUSTFS_ADMIN_PASSWORD" >/dev/null 2>&1 \
  && rc bucket list rustfs >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  if [ $attempts -ge $max_attempts ]; then
    printf '❌ Failed to connect to RustFS after %s attempts\n' $max_attempts
    exit 1
  fi
  printf '...still waiting attempt %s/%s\n' $attempts $max_attempts
  sleep 2
done
echo '🔗 RustFS reachable; alias configured.'

echo '🪣 Creating bucket (idempotent)...'
rc bucket create "rustfs/$RUSTFS_BUCKET_NAME" --ignore-existing

if [ -n "${RUSTFS_CORS_ALLOWED_ORIGINS:-}" ]; then
  echo '🌐 Applying bucket CORS configuration...'
  cors_file="/tmp/formbricks-cors.xml"

  cat > "$cors_file" << EOF
<CORSConfiguration>
  <CORSRule>
EOF

  old_ifs=$IFS
  IFS=','
  for origin in $RUSTFS_CORS_ALLOWED_ORIGINS; do
    trimmed_origin=$(printf '%s' "$origin" | tr -d '[:space:]')
    if [ -n "$trimmed_origin" ]; then
      printf '    <AllowedOrigin>%s</AllowedOrigin>\n' "$trimmed_origin" >> "$cors_file"
    fi
  done
  IFS=$old_ifs

  cat >> "$cors_file" << EOF
    <AllowedMethod>GET</AllowedMethod>
    <AllowedMethod>HEAD</AllowedMethod>
    <AllowedMethod>POST</AllowedMethod>
    <AllowedMethod>PUT</AllowedMethod>
    <AllowedMethod>DELETE</AllowedMethod>
    <AllowedHeader>*</AllowedHeader>
    <ExposeHeader>ETag</ExposeHeader>
    <MaxAgeSeconds>3000</MaxAgeSeconds>
  </CORSRule>
</CORSConfiguration>
EOF

  rc bucket cors set "rustfs/$RUSTFS_BUCKET_NAME" "$cors_file"
  echo 'CORS configuration applied successfully.'
fi

echo '📄 Creating JSON policy file...'
cat > /tmp/formbricks-policy.json << EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject", "s3:PutObject"],
      "Resource": ["arn:aws:s3:::$RUSTFS_BUCKET_NAME/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": ["arn:aws:s3:::$RUSTFS_BUCKET_NAME"]
    }
  ]
}
EOF

echo '🔒 Applying policy (creates it, or replaces an existing one)...'
# Applied on every start rather than created once, so a permission a release adds (s3:AbortMultipartUpload,
# for attachment exports) reaches installations whose policy already exists.
rc admin policy create rustfs "$RUSTFS_POLICY_NAME" /tmp/formbricks-policy.json
echo 'Policy applied successfully.'

echo '👤 Creating service user (idempotent)...'
if ! rc admin user info rustfs "$RUSTFS_SERVICE_USER" >/dev/null 2>&1; then
  rc admin user add rustfs "$RUSTFS_SERVICE_USER" "$RUSTFS_SERVICE_PASSWORD"
  echo 'User created successfully.'
else
  echo 'User already exists, skipping creation.'
fi

echo '🔗 Attaching policy to user (idempotent)...'
rc admin policy attach rustfs "$RUSTFS_POLICY_NAME" --user "$RUSTFS_SERVICE_USER"

echo '✅ RustFS setup complete!'
RUSTFS_SCRIPT_EOF

  chmod 755 "$target_path"
}

upsert_dotenv_var() {
  local key="$1"
  local value="$2"
  local env_file="${3:-.env}"
  local tmp_file

  touch "$env_file"
  chmod 600 "$env_file"
  tmp_file=$(mktemp)

  awk -v insert_key="$key" -v insert_val="$value" '
    BEGIN { updated=0 }
    $0 ~ "^" insert_key "=" {
      print insert_key "=" insert_val
      updated=1
      next
    }
    { print }
    END {
      if (!updated) {
        print insert_key "=" insert_val
      }
    }
  ' "$env_file" >"$tmp_file" && mv "$tmp_file" "$env_file"
}

write_rustfs_env_file() {
  local env_file="${1:-.env}"

  upsert_dotenv_var "FORMBRICKS_RUSTFS_ADMIN_USER" "$rustfs_admin_user" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_ADMIN_PASSWORD" "$rustfs_admin_password" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_SERVICE_USER" "$rustfs_service_user" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_SERVICE_PASSWORD" "$rustfs_service_password" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_BUCKET_NAME" "$rustfs_bucket_name" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_POLICY_NAME" "$rustfs_policy_name" "$env_file"
  upsert_dotenv_var "FORMBRICKS_RUSTFS_REGION" "us-east-1" "$env_file"
}

detect_docker_apt_repository() {
  local os_release_file="${1:-/etc/os-release}"
  local distro codename

  [ -r "$os_release_file" ] || return 1
  distro=$(. "$os_release_file" && printf '%s' "${ID:-}") || return 1

  case "$distro" in
    debian) codename=$(. "$os_release_file" && printf '%s' "${VERSION_CODENAME:-}") || return 1 ;;
    ubuntu) codename=$(. "$os_release_file" && printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}") || return 1 ;;
    *) return 1 ;;
  esac

  [[ "$codename" =~ ^[a-z][a-z0-9-]*$ ]] || return 1
  printf '%s %s\n' "$distro" "$codename"
}

docker_apt_source_line() {
  printf 'deb [arch=%s signed-by=%s] https://download.docker.com/linux/%s %s stable\n' "$3" "$4" "$1" "$2"
}

# The old installer wrote this one invalid entry on Debian. Disable only that exact entry so
# its apt failure cannot prevent a rerun, and keep the original outside apt's source directory.
quarantine_legacy_docker_apt_source() {
  local distro="$1" codename="$2" architecture="$3" source_file="$4" key_file="$5"
  local backup_dir="${6:-/var/tmp}" contents normalized expected backup_file

  [[ "$distro" == debian && -f "$source_file" ]] || return 0
  contents=$(cat "$source_file") || return 1
  normalized=$(printf '%s\n' "$contents" | awk '{$1=$1; print}') || return 1
  expected=$(docker_apt_source_line ubuntu "$codename" "$architecture" "$key_file")
  [[ "$normalized" == "$expected" ]] || return 0

  backup_file=$(mktemp "$backup_dir/formbricks-docker-list.XXXXXXXX") || return 1
  if ! sudo cp -p "$source_file" "$backup_file" || ! sudo rm "$source_file"; then
    echo "❌ Could not safely disable the old Docker apt source at $source_file." >&2
    echo "Its backup is at $backup_file; check the active source before updating apt." >&2
    return 1
  fi

  echo "ℹ️ Disabled the old invalid Docker apt source; backup: $backup_file" >&2
  printf '%s\n' "$backup_file"
}

# Reuse a matching source without modifying its key. An unfamiliar source needs an operator's
# decision; writing another Docker source beside it can create conflicting Signed-By settings.
existing_docker_apt_source() {
  local distro="$1" codename="$2" architecture="$3" source_file="$4" key_file="$5"
  local modern_source="${source_file%.list}.sources" contents normalized expected modern_key_file

  if [[ -e "$source_file" && -e "$modern_source" ]]; then
    echo "❌ Both $source_file and $modern_source exist. Resolve the Docker apt sources before continuing." >&2
    return 1
  fi

  if [[ -e "$source_file" ]]; then
    contents=$(cat "$source_file") || return 1
    normalized=$(printf '%s\n' "$contents" | awk '{$1=$1; print}') || return 1
    expected=$(docker_apt_source_line "$distro" "$codename" "$architecture" "$key_file")
    if [[ "$normalized" == "$expected" ]]; then
      if [[ ! -f "$key_file" || ! -r "$key_file" ]]; then
        echo "❌ Docker apt source $source_file references missing or unreadable key $key_file." >&2
        return 1
      fi
      printf 'reuse\n'
      return
    fi
  elif [[ -e "$modern_source" ]]; then
    if [[ $(grep -Ec '^Types:' "$modern_source") -eq 1 ]] &&
      ! grep -Eqi '^Enabled:[[:space:]]+no[[:space:]]*$' "$modern_source" &&
      grep -Eq '^Types:[[:space:]]+deb[[:space:]]*$' "$modern_source" &&
      grep -Eq "^URIs:[[:space:]]+https://download[.]docker[.]com/linux/$distro[[:space:]]*$" "$modern_source" &&
      grep -Eq "^Suites:[[:space:]]+$codename[[:space:]]*$" "$modern_source" &&
      grep -Eq '^Components:[[:space:]]+stable[[:space:]]*$' "$modern_source" &&
      (! grep -Eq '^Architectures:' "$modern_source" ||
        grep -Eq "^Architectures:[[:space:]]+$architecture[[:space:]]*$" "$modern_source") &&
      grep -Eq '^Signed-By:[[:space:]]+/[^[:space:]]+[[:space:]]*$' "$modern_source"; then
      modern_key_file=$(sed -nE 's/^Signed-By:[[:space:]]+(\/[^[:space:]]+)[[:space:]]*$/\1/p' "$modern_source") || return 1
      if [[ ! -f "$modern_key_file" || ! -r "$modern_key_file" ]]; then
        echo "❌ Docker apt source $modern_source references missing or unreadable key $modern_key_file." >&2
        return 1
      fi
      printf 'reuse\n'
      return
    fi
  else
    printf 'create\n'
    return
  fi

  echo "❌ An unfamiliar Docker apt source exists. Resolve it before automatic Docker installation." >&2
  echo "Check $source_file and $modern_source; neither was changed." >&2
  return 1
}

setup_docker_apt_repository() (
  # These variables belong to this subshell. Keep them visible to its EXIT trap on Bash 3.2 too.
  distro="$1"
  codename="$2"
  architecture="$3"
  source_file="$4"
  key_file="$5"
  key_backup=""
  key_published=false
  source_published=false
  validated=false

  temp_dir=$(mktemp -d) || exit 1
  key_stage="${key_file}.formbricks.$$"
  source_stage="${source_file}.formbricks.$$"

  cleanup_docker_apt_repository() {
    if [[ "$validated" != true ]]; then
      if [[ "$source_published" == true ]] && ! sudo rm -f "$source_file"; then
        echo "❌ Could not remove $source_file after repository failure; remove it before using apt." >&2
      fi
      if [[ "$key_published" == true ]]; then
        if [[ -n "$key_backup" ]]; then
          if ! sudo cp -p "$key_backup" "$key_file"; then
            echo "❌ Could not restore the previous Docker key at $key_file." >&2
          fi
        elif ! sudo rm -f "$key_file"; then
          echo "❌ Could not remove the new Docker key at $key_file." >&2
        fi
      fi
    fi
    sudo rm -f "$key_stage" "$source_stage" || true
    rm -rf "$temp_dir"
  }
  trap cleanup_docker_apt_repository EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  if ! curl -fsSL -o "$temp_dir/docker-key.asc" "https://download.docker.com/linux/$distro/gpg"; then
    echo "❌ Could not download Docker's $distro repository key." >&2
    exit 1
  fi
  if ! gpg --batch --dearmor -o "$temp_dir/docker.gpg" "$temp_dir/docker-key.asc"; then
    echo "❌ Could not decode Docker's $distro repository key." >&2
    exit 1
  fi
  docker_apt_source_line "$distro" "$codename" "$architecture" "$key_file" >"$temp_dir/docker.list"

  if ! sudo mkdir -m 0755 -p "$(dirname "$key_file")"; then
    echo "❌ Could not create the Docker apt keyring directory." >&2
    exit 1
  fi
  if [[ -e "$key_file" ]]; then
    key_backup="$temp_dir/previous-docker.gpg"
    if ! sudo cp -p "$key_file" "$key_backup"; then
      echo "❌ Could not back up the existing Docker repository key." >&2
      exit 1
    fi
  fi
  if ! sudo install -m 0644 "$temp_dir/docker.gpg" "$key_stage" || ! sudo mv -f "$key_stage" "$key_file"; then
    echo "❌ Could not publish the Docker repository key." >&2
    exit 1
  fi
  key_published=true

  # A hard link publishes atomically without replacing a source that appeared after preflight.
  if ! sudo install -m 0644 "$temp_dir/docker.list" "$source_stage" || ! sudo ln "$source_stage" "$source_file"; then
    echo "❌ Could not publish the Docker apt source." >&2
    exit 1
  fi
  source_published=true

  echo "🔄 Updating your package list again."
  if ! sudo apt-get -o APT::Update::Error-Mode=any update; then
    echo "❌ Package lists could not be updated after adding Docker's $distro source. The new source has been removed; check the apt error above." >&2
    exit 1
  fi
  validated=true
)

formbricks_docker_command=(docker)

configure_formbricks_docker_command() {
  if docker info >/dev/null 2>&1; then
    formbricks_docker_command=(docker)
    return
  fi

  if command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
    formbricks_docker_command=(sudo docker)
    return
  fi

  return 1
}

run_formbricks_docker_compose() {
  "${formbricks_docker_command[@]}" compose "$@"
}

# Compose reports only an exit code when a one-shot service such as a migration fails, so name each service
# container that exited with an error and the command that shows its logs.
report_failed_formbricks_services() {
  local failed_services service

  failed_services=$(run_formbricks_docker_compose ps --all --status exited --format '{{.Service}} {{.ExitCode}}' \
    2>/dev/null | awk '$2 != "" && $2 != 0 { print $1 }' | sort -u)

  if [[ -z "$failed_services" ]]; then
    echo "Check the Compose output above. From the directory that contains formbricks/, run"
    echo "'./formbricks.sh status' to see every service and './formbricks.sh logs <service>' to read one."
    return
  fi

  echo "These services exited with an error. From the directory that contains formbricks/, read their logs with:"
  while IFS= read -r service; do
    echo "   ./formbricks.sh logs $service"
  done <<<"$failed_services"
}

# Runs one step of the first startup. stdin is closed so a Compose command can never read the installer's input.
run_formbricks_startup_step() {
  local description="$1"
  local status=0
  shift

  run_formbricks_docker_compose "$@" </dev/null || status=$?
  if [[ $status -ne 0 ]]; then
    echo "❌ Formbricks setup stopped while $description (exit code $status)." >&2
    report_failed_formbricks_services >&2
  fi
  return "$status"
}

start_formbricks_stack() {
  run_formbricks_startup_step "starting the database and SpiceDB" \
    up -d postgres authzed-db-bootstrap spicedb-migrate spicedb formbricks-migrate || return
  run_formbricks_startup_step "running the Formbricks database migration" wait formbricks-migrate || return
  run_formbricks_startup_step "preparing the AuthZed permission graph" \
    --profile authzed-ops run --rm --interactive=false -T authzed-ops upgrade prepare || return
  run_formbricks_startup_step "checking the AuthZed permission graph" \
    --profile authzed-ops run --rm --interactive=false -T authzed-ops upgrade check || return
  run_formbricks_startup_step "starting Formbricks" up -d || return
}

# Explains, on stderr, why `upgrade check` stopped the update and what to do next. The check's own JSON stays the
# only thing it printed on stdout. Exit 2 means blocked, which has several causes (a changed permission schema is the
# usual one on a minor upgrade), so this names none of them: the guide and the check's output tell them apart.
report_stopped_upgrade_check() {
  local check_status="$1"
  if [[ $check_status -eq 2 ]]; then
    echo "❌ The upgrade check blocked this update. The running containers were not changed." >&2
    echo "   Read the check's output above for the cause: SpiceDB that is not healthy must be fixed first, while a" >&2
    echo "   changed permission schema or pending permission data needs upgrade preparation before the new version" >&2
    echo "   can start. Resolve the cause, back up, stop the app and run the preparation if it needs one, then run" >&2
    echo "   the update again:" >&2
  else
    echo "❌ The upgrade check could not finish (exit code $check_status), so the update stopped. The running containers were not changed." >&2
    echo "   Fix the cause shown above and run the update again. If preparation is needed, follow:" >&2
  fi
  echo "   $upgrade_preparation_url" >&2
}

# Prints the rendered Compose model of an installation as JSON. The keys an installation keeps in its own files are
# unset first, because Compose prefers a shell value over .env and the installer's shell must not stand in for them.
render_existing_compose() {
  local compose_file="$1"
  local env_file="${2:-}"
  local compose_args=(-f "$compose_file")

  if [ -n "$env_file" ]; then
    compose_args=(--env-file "$env_file" "${compose_args[@]}")
  fi

  if ! command -v docker >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
    return 1
  fi

  (
    unset POSTGRES_PASSWORD POSTGRES_PASSWORD_URL_ENCODED BETTER_AUTH_SECRET NEXTAUTH_SECRET ENCRYPTION_KEY CRON_SECRET
    run_formbricks_docker_compose "${compose_args[@]}" config --format json 2>/dev/null
  )
}

# Reads one service's environment value from a rendered Compose model on stdin. Fails when the value is unset, empty,
# spans lines, or still holds an unresolved dollar sign.
rendered_compose_env_value() {
  local service="$1"
  local key="$2"
  local encoded_value
  local rendered_value
  local without_escaped_dollars

  encoded_value=$(jq -er --arg service "$service" --arg key "$key" '
      .services[$service].environment[$key]
      | select(type == "string" and length > 0)
      | select((contains("\n") or contains("\r")) | not)
      | @base64
    ') || return 1

  rendered_value=$(printf '%s' "$encoded_value" | base64 --decode) || return 1
  # Compose doubles literal dollar signs in its rendered model so that the model can be parsed again.
  without_escaped_dollars=${rendered_value//\$\$/}
  if [[ "$without_escaped_dollars" == *\$* ]]; then
    return 1
  fi

  printf '%s' "${rendered_value//\$\$/\$}"
}

read_rendered_compose_password() {
  local compose_file="$1"
  local env_file="${2:-}"
  local rendered_config

  rendered_config=$(render_existing_compose "$compose_file" "$env_file") || return 1
  printf '%s' "$rendered_config" | rendered_compose_env_value postgres POSTGRES_PASSWORD
}

read_existing_postgres_password() {
  local env_file="${1:-.env}"
  local compose_file="${2:-docker-compose.yml}"
  local existing_password

  if [ -f "$env_file" ]; then
    if [ ! -f "$compose_file" ]; then
      echo "❌ Could not safely resolve the existing PostgreSQL password. Refusing to rewrite $env_file." >&2
      return 1
    fi

    if existing_password=$(read_rendered_compose_password "$compose_file" "$env_file"); then
      printf '%s' "$existing_password"
      return
    fi

    echo "❌ Could not safely resolve the existing PostgreSQL password. Refusing to rewrite $env_file." >&2
    return 1
  fi

  if [ -f "$compose_file" ]; then
    if existing_password=$(read_rendered_compose_password "$compose_file"); then
      printf '%s' "$existing_password"
      return
    fi

    echo "❌ Could not safely resolve the existing PostgreSQL password. Refusing to rewrite .env." >&2
    return 1
  fi

  return 0
}

# Reads the secrets an earlier install wrote into docker-compose.yml, before the installer downloads a fresh one over
# it, so a rerun writes them back instead of new ones (ENG-7615). New ones would sign every user out, lock out every
# 2FA user and make single-use links and encrypted integration tokens unreadable. Sets existing_auth_secret,
# existing_encryption_key and existing_cron_secret, each left empty when the earlier install has no value for it.
read_existing_install_secrets() {
  local compose_file="${1:-docker-compose.yml}"
  local env_file="${2:-.env}"
  local rendered_config

  existing_auth_secret=""
  existing_encryption_key=""
  existing_cron_secret=""

  if [ ! -f "$compose_file" ]; then
    return 0
  fi
  if [ ! -f "$env_file" ]; then
    env_file=""
  fi

  if ! rendered_config=$(render_existing_compose "$compose_file" "$env_file"); then
    echo "❌ Could not read the existing secrets from $compose_file. Refusing to replace them." >&2
    return 1
  fi

  existing_encryption_key=$(read_existing_app_secret "$rendered_config" ENCRYPTION_KEY) || return 1
  existing_cron_secret=$(read_existing_app_secret "$rendered_config" CRON_SECRET) || return 1
  existing_auth_secret=$(read_existing_app_secret "$rendered_config" BETTER_AUTH_SECRET) || return 1
  # An install from before the rename keeps its auth secret under the legacy key only.
  if [ -z "$existing_auth_secret" ]; then
    existing_auth_secret=$(read_existing_app_secret "$rendered_config" NEXTAUTH_SECRET) || return 1
  fi
}

# Prints the formbricks service's value for a key from a rendered Compose model, or nothing when the key is unset or
# empty. Fails when a value is there but cannot be read back exactly: generating a new one would lose it.
read_existing_app_secret() {
  local rendered_config="$1"
  local key="$2"

  if ! printf '%s' "$rendered_config" | jq -e --arg key "$key" '
      .services.formbricks.environment[$key] | type == "string" and length > 0
    ' >/dev/null; then
    return 0
  fi

  if ! printf '%s' "$rendered_config" | rendered_compose_env_value formbricks "$key"; then
    echo "❌ Could not read the existing $key exactly. Refusing to replace it." >&2
    return 1
  fi
}

# Sets the rustfs_* credential variables for the bundled RustFS. A rerun keeps the credentials an earlier install
# wrote into .env, because the rustfs-data volume already holds those accounts (ENG-7615); only an install with none
# of them gets new ones. An incomplete set stops the install: generating all four would overwrite the ones still there.
prepare_rustfs_credentials() {
  local env_file="${1:-.env}"
  local admin_user="" admin_password="" service_user="" service_password=""
  local present=0
  local key

  if [ -f "$env_file" ]; then
    admin_user=$(read_dotenv_raw_value "$env_file" FORMBRICKS_RUSTFS_ADMIN_USER)
    admin_password=$(read_dotenv_raw_value "$env_file" FORMBRICKS_RUSTFS_ADMIN_PASSWORD)
    service_user=$(read_dotenv_raw_value "$env_file" FORMBRICKS_RUSTFS_SERVICE_USER)
    service_password=$(read_dotenv_raw_value "$env_file" FORMBRICKS_RUSTFS_SERVICE_PASSWORD)
  fi
  for key in "$admin_user" "$admin_password" "$service_user" "$service_password"; do
    if [ -n "$key" ]; then
      present=$((present + 1))
    fi
  done

  if [ "$present" -eq 4 ]; then
    echo "🔑 Keeping the existing RustFS credentials from .env."
    rustfs_admin_user="$admin_user"
    rustfs_admin_password="$admin_password"
    rustfs_service_user="$service_user"
    rustfs_service_password="$service_password"
    return 0
  fi

  if [ "$present" -gt 0 ]; then
    echo "❌ $env_file holds only some of the RustFS credentials (FORMBRICKS_RUSTFS_ADMIN_USER, FORMBRICKS_RUSTFS_ADMIN_PASSWORD, FORMBRICKS_RUSTFS_SERVICE_USER, FORMBRICKS_RUSTFS_SERVICE_PASSWORD). Refusing to replace them." >&2
    echo "Restore the missing values in $env_file, then rerun this script." >&2
    return 1
  fi

  echo "🔑 Generating RustFS credentials..."
  rustfs_admin_user="formbricks-$(openssl rand -hex 4)"
  rustfs_admin_password=$(openssl rand -base64 20)
  rustfs_service_user="formbricks-service-$(openssl rand -hex 4)"
  rustfs_service_password=$(openssl rand -base64 20)
  if [ -z "$rustfs_admin_password" ] || [ -z "$rustfs_service_password" ]; then
    echo "❌ Could not generate the RustFS credentials with openssl." >&2
    return 1
  fi
}

# Prints the last `KEY=value` of a .env file as upsert_dotenv_var wrote it, unquoted and unescaped.
read_dotenv_raw_value() {
  awk -v key="$2" 'index($0, key "=") == 1 { value = substr($0, length(key) + 2) } END { printf "%s", value }' "$1"
}

# Writes the app's secrets into a freshly downloaded docker-compose.yml and into .env. A value read from the earlier
# install by read_existing_install_secrets, or already in .env, is written back; only a missing one is generated
# (ENG-7615).
write_install_secrets() {
  local compose_file="${1:-docker-compose.yml}"
  local env_file="${2:-.env}"
  local postgres_password="${3:-}"
  local auth_secret
  local encryption_key
  local cron_secret
  local env_file_existed="n"

  # One value written under both keys. Two `openssl` calls would hand a fresh install the two-secrets-disagreeing
  # configuration on day one. The legacy key is still written because this script seds a docker-compose.yml freshly
  # downloaded from `stable`, so script and compose file are version-skewed by design: an older compose file has only
  # the legacy key to match.
  # This runs under `if !`, where `set -e` is off, so every generated value and every write is checked.
  auth_secret=${existing_auth_secret:-$(openssl rand -hex 32)}
  encryption_key=${existing_encryption_key:-$(openssl rand -hex 32)}
  cron_secret=${existing_cron_secret:-$(openssl rand -hex 32)}
  if [ -z "$auth_secret" ] || [ -z "$encryption_key" ] || [ -z "$cron_secret" ]; then
    echo "❌ Could not generate the app's secrets with openssl."
    return 1
  fi

  # Report what actually landed. An older docker-compose.yml from `stable` carries only the legacy key and the first
  # write matches nothing, so claiming success either way would hide an install left with an empty secret.
  if set_compose_secret "$compose_file" BETTER_AUTH_SECRET "$auth_secret"; then
    set_compose_secret "$compose_file" NEXTAUTH_SECRET "$auth_secret" || true
    report_install_secret "BETTER_AUTH_SECRET" "$existing_auth_secret"
  elif set_compose_secret "$compose_file" NEXTAUTH_SECRET "$auth_secret"; then
    report_install_secret "NEXTAUTH_SECRET" "$existing_auth_secret"
  else
    echo "❌ Could not set an auth secret in $compose_file - no BETTER_AUTH_SECRET or NEXTAUTH_SECRET line to update."
    return 1
  fi

  if ! set_compose_secret "$compose_file" ENCRYPTION_KEY "$encryption_key"; then
    echo "❌ Could not set ENCRYPTION_KEY in $compose_file - no empty ENCRYPTION_KEY line to update."
    return 1
  fi
  report_install_secret "ENCRYPTION_KEY" "$existing_encryption_key"

  if ! set_compose_secret "$compose_file" CRON_SECRET "$cron_secret"; then
    echo "❌ Could not set CRON_SECRET in $compose_file - no empty CRON_SECRET line to update."
    return 1
  fi
  report_install_secret "CRON_SECRET" "$existing_cron_secret"

  if [ -f "$env_file" ]; then
    env_file_existed="y"
  fi
  write_generated_env_file "$env_file" "$postgres_password" || return 1
  if [ "$env_file_existed" = "y" ]; then
    echo "🚗 Kept the existing PostgreSQL, Hub, Cube, and AuthZed secrets in .env and generated any that were missing."
  elif [ -n "$postgres_password" ]; then
    echo "🚗 Kept the existing PostgreSQL password and generated Hub, Cube, and AuthZed secrets in .env."
  else
    echo "🚗 Generated PostgreSQL, Hub, Cube, and AuthZed secrets in .env successfully!"
  fi
}

# Fills the empty `KEY:` line of a freshly downloaded docker-compose.yml, and fails when no such line took the value. A
# kept secret need not be hex, so the value is written as a double-quoted YAML string that Compose renders back
# unchanged, then escaped for sed.
set_compose_secret() {
  local compose_file="$1"
  local key="$2"
  local scalar
  local sed_scalar

  scalar=$(serialize_dotenv_value "$3")
  sed_scalar=${scalar//\\/\\\\}
  sed_scalar=${sed_scalar//&/\\&}
  sed_scalar=${sed_scalar//|/\\|}
  sed -i "/${key}:$/s|${key}:.*|${key}: ${sed_scalar}|" "$compose_file" || return 1
  grep -qF "${key}: ${scalar}" "$compose_file"
}

report_install_secret() {
  local key="$1"
  local existing_value="$2"

  if [ -n "$existing_value" ]; then
    echo "🚗 Kept the existing $key."
  else
    echo "🚗 $key updated successfully!"
  fi
}

url_encode() {
  local LC_ALL=C
  local value="$1"
  local encoded=""
  local char
  local byte
  local i

  for ((i = 0; i < ${#value}; i++)); do
    char=${value:i:1}
    case "$char" in
      [a-zA-Z0-9.~_-]) encoded+="$char" ;;
      *)
        printf -v byte '%d' "'$char"
        printf -v encoded '%s%%%02X' "$encoded" "$((byte & 255))"
        ;;
    esac
  done

  printf '%s' "$encoded"
}

serialize_dotenv_value() {
  local value="$1"

  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//\$/\$\$}

  printf '"%s"' "$value"
}

write_generated_env_file() (
  local env_file="${1:-.env}"
  local postgres_password="${2:-}"
  local hub_api_key="${3:-}"
  local cubejs_api_secret="${4:-}"
  local authzed_token="${5:-}"
  local authzed_database_password="${6:-}"
  local serialized_postgres_password
  local postgres_password_url_encoded
  local tmp_file

  append_if_missing() {
    local key="$1"
    local value="$2"
    local status=0

    grep -Eq "^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=" "$tmp_file" || status=$?
    case "$status" in
      0) return 0 ;;
      1) printf '%s=%s\n' "$key" "$value" >>"$tmp_file" ;;
      *) return 1 ;;
    esac
  }

  # Callers run this under `if !` or `||`, where `set -e` is off, so every step that can fail is checked and the old
  # .env is only replaced once the new one is complete.
  umask 077
  postgres_password=${postgres_password:-$(openssl rand -hex 32)}
  hub_api_key=${hub_api_key:-$(openssl rand -hex 32)}
  cubejs_api_secret=${cubejs_api_secret:-$(openssl rand -hex 32)}
  authzed_token=${authzed_token:-$(openssl rand -hex 32)}
  authzed_database_password=${authzed_database_password:-$(openssl rand -hex 32)}
  if [ -z "$postgres_password" ] || [ -z "$hub_api_key" ] || [ -z "$cubejs_api_secret" ] ||
    [ -z "$authzed_token" ] || [ -z "$authzed_database_password" ]; then
    echo "❌ Could not generate the .env secrets with openssl." >&2
    exit 1
  fi
  serialized_postgres_password=$(serialize_dotenv_value "$postgres_password") || exit 1
  postgres_password_url_encoded=$(url_encode "$postgres_password") || exit 1

  tmp_file=$(mktemp "${env_file}.tmp.XXXXXX") || exit 1
  trap 'rm -f "$tmp_file"' EXIT

  # A Hub key or Cube secret the file already holds stays, like the AuthZed ones below: the Hub's callers and Cube's
  # tokens are bound to it (ENG-7615). Only an empty one is replaced.
  if [ -f "$env_file" ]; then
    awk '
      /^[[:space:]]*(export[[:space:]]+)?(POSTGRES_PASSWORD|POSTGRES_PASSWORD_URL_ENCODED|CUBEJS_JWT_ISSUER|CUBEJS_JWT_AUDIENCE)[[:space:]]*=/ { next }
      /^[[:space:]]*(export[[:space:]]+)?(HUB_API_KEY|CUBEJS_API_SECRET)[[:space:]]*=[[:space:]]*(""|\047\047)?[[:space:]]*(#.*)?$/ { next }
      { print }
    ' "$env_file" >"$tmp_file" || exit 1
  fi

  cat <<EOF >>"$tmp_file" || exit 1
POSTGRES_PASSWORD=$serialized_postgres_password
POSTGRES_PASSWORD_URL_ENCODED=$postgres_password_url_encoded
CUBEJS_JWT_ISSUER=formbricks-web
CUBEJS_JWT_AUDIENCE=formbricks-cube
EOF

  append_if_missing "HUB_API_KEY" "$hub_api_key" || exit 1
  append_if_missing "CUBEJS_API_SECRET" "$cubejs_api_secret" || exit 1
  append_if_missing "AUTHZED_TOKEN" "$authzed_token" || exit 1
  append_if_missing "AUTHZED_DATABASE_PASSWORD" "$authzed_database_password" || exit 1
  append_if_missing "AUTHZED_ENABLED" "true" || exit 1
  # The migration container reads this file but does not inherit the app service's Compose defaults.
  append_if_missing "AUTHZED_ENDPOINT" "spicedb:50051" || exit 1
  append_if_missing "AUTHZED_SYSTEM_KEY" "formbricks" || exit 1
  append_if_missing "AUTHZED_CONSISTENCY" "fully_consistent" || exit 1
  append_if_missing "FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED" "true" || exit 1

  chmod 600 "$tmp_file" || exit 1
  mv "$tmp_file" "$env_file" || exit 1
  trap - EXIT
)

write_base_env_file() {
  local env_file="${1:-.env}"
  local hub_key="$2"
  local cube_secret="$3"
  local authzed_token="$4"
  local authzed_database_password="$5"

  umask 077
  : >"$env_file"
  write_generated_env_file "$env_file" "" "$hub_key" "$cube_secret" "$authzed_token" "$authzed_database_password"
}

# Writes Traefik's static configuration. Both entry points refuse every encoded character Traefik can screen
# request paths for, as Traefik itself did by default until v3.6.7, and as its docs advise whenever a backend may
# decode them: otherwise a router matches one path and the backend acts on another. An encoded slash, for one,
# carried /api%2Fauth/... past the auth routers and their body cap (ENG-3977).
write_traefik_config() {
  local target_path="$1"
  local hsts_enabled="$2"
  local https_setup="$3"
  local email_address="$4"
  local http_redirection=""
  local hsts_middlewares=""
  local cert_resolver=""
  local certificates_resolvers=""
  local encoded_characters="encodedCharacters:
        allowEncodedSlash: false
        allowEncodedBackSlash: false
        allowEncodedNullCharacter: false
        allowEncodedSemicolon: false
        allowEncodedPercent: false
        allowEncodedQuestionMark: false
        allowEncodedHash: false"

  if [[ $hsts_enabled == "y" ]]; then
    hsts_middlewares="middlewares:
        - hstsHeader"
    http_redirection="redirections:
        entryPoint:
          to: websecure
          scheme: https
          permanent: true"
  fi

  if [[ $https_setup == "y" ]]; then
    cert_resolver="certResolver: default"
    certificates_resolvers="certificatesResolvers:
  default:
    acme:
      email: $email_address
      storage: acme.json
      caServer: "https://acme-v02.api.letsencrypt.org/directory"
      tlsChallenge: {}"
  fi

  cat <<EOT >"$target_path"
entryPoints:
  web:
    address: ":80"
    http:
      $http_redirection
      $encoded_characters
    transport:
      respondingTimeouts:
        readTimeout: 60s
  websecure:
    address: ":443"
    transport:
      respondingTimeouts:
        readTimeout: 60s
    http:
      tls:
        $cert_resolver
        options: default
      $hsts_middlewares
      $encoded_characters
providers:
  docker:
    watch: true
    exposedByDefault: false
  file:
    directory: /
$certificates_resolvers
EOT
}

add_formbricks_traefik_labels() {
  local compose_file="${1:-docker-compose.yml}"
  local formbricks_domain_name="$2"
  local formbricks_hsts_enabled="$3"
  local formbricks_https_setup="$4"
  local tmp_file="${compose_file}.tmp"

  if ! awk -v domain_name="$formbricks_domain_name" -v hsts_enabled="$formbricks_hsts_enabled" -v https_setup="$formbricks_https_setup" '
BEGIN { in_formbricks = 0; inserted = 0 }
/^  formbricks:$/ { in_formbricks = 1 }
in_formbricks && /^  [A-Za-z0-9_-]+:/ && !/^  formbricks:$/ { in_formbricks = 0 }
{
    if (in_formbricks && !inserted && $0 ~ /^    environment:$/) {
        print "    labels:"
        print "      - \"traefik.enable=true\""
        print "      - \"traefik.http.routers.formbricks.rule=Host(`" domain_name "`)\""
        print "      - \"traefik.http.routers.formbricks.entrypoints=websecure\""
        print "      - \"traefik.http.routers.formbricks.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.formbricks.tls.certresolver=default\""
        }
        print "      - \"traefik.http.services.formbricks.loadbalancer.server.port=3000\""
        print "      - \"traefik.http.routers.feedback-records-token.rule=Host(`" domain_name "`) && Path(`/api/v3/feedbackRecords/token`)\""
        print "      - \"traefik.http.routers.feedback-records-token.entrypoints=websecure\""
        print "      - \"traefik.http.routers.feedback-records-token.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.feedback-records-token.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.feedback-records-token.service=formbricks\""
        print "      - \"traefik.http.routers.feedback-records-token.priority=200\""
        # Every /api/auth/* route answers anonymous callers, so Traefik refuses a request body over 1 MiB before it
        # reaches the app (ENG-3977): an edge ceiling, set above the 256 KiB auth limit in the app (ENG-3846). The
        # buffering middleware reads the whole request first (413 past maxRequestBodyBytes), so a slow sender ties
        # up Traefik, bounded by the entrypoint readTimeout, instead of the app. The in-memory request threshold is
        # pinned to the same 1 MiB, so no accepted request body spills to disk. Only auth routes get it (the imports
        # take up to 16 MiB). Priority 1000 beats the catch-all, whose default priority is the length of its Host()
        # rule: at most 261, for a 253-character domain.
        print "      - \"traefik.http.middlewares.auth-body-limit.buffering.maxRequestBodyBytes=1048576\""
        print "      - \"traefik.http.middlewares.auth-body-limit.buffering.memRequestBodyBytes=1048576\""
        print "      - \"traefik.http.routers.formbricks-auth.rule=Host(`" domain_name "`) && PathPrefix(`/api/auth`)\""
        print "      - \"traefik.http.routers.formbricks-auth.entrypoints=websecure\""
        print "      - \"traefik.http.routers.formbricks-auth.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.formbricks-auth.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.formbricks-auth.service=formbricks\""
        print "      - \"traefik.http.routers.formbricks-auth.priority=1000\""
        print "      - \"traefik.http.routers.formbricks-auth.middlewares=auth-body-limit\""
        if (hsts_enabled == "y") {
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsSeconds=31536000\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.forceSTSHeader=true\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsPreload=true\""
            print "      - \"traefik.http.middlewares.hstsHeader.headers.stsIncludeSubdomains=true\""
        } else {
            print "      - \"traefik.http.routers.formbricks_http.entrypoints=web\""
            print "      - \"traefik.http.routers.formbricks_http.rule=Host(`" domain_name "`)\""
            print "      - \"traefik.http.routers.feedback-records-token-http.rule=Host(`" domain_name "`) && Path(`/api/v3/feedbackRecords/token`)\""
            print "      - \"traefik.http.routers.feedback-records-token-http.entrypoints=web\""
            print "      - \"traefik.http.routers.feedback-records-token-http.service=formbricks\""
            print "      - \"traefik.http.routers.feedback-records-token-http.priority=200\""
            print "      - \"traefik.http.routers.formbricks-auth-http.rule=Host(`" domain_name "`) && PathPrefix(`/api/auth`)\""
            print "      - \"traefik.http.routers.formbricks-auth-http.entrypoints=web\""
            print "      - \"traefik.http.routers.formbricks-auth-http.service=formbricks\""
            print "      - \"traefik.http.routers.formbricks-auth-http.priority=1000\""
            print "      - \"traefik.http.routers.formbricks-auth-http.middlewares=auth-body-limit\""
        }
        inserted = 1
    }
    print
}
END {
    if (!inserted) {
        exit 1
    }
}
' "$compose_file" >"$tmp_file"; then
    rm -f "$tmp_file"
    echo "❌ Failed to add Traefik labels to the formbricks service."
    return 1
  fi

  mv "$tmp_file" "$compose_file"
}

install_formbricks() {
  local docker_apt_repository docker_apt_distro docker_apt_codename docker_apt_architecture
  local docker_apt_source_status os_description docker_installed=false
  local os_release_file="${1:-/etc/os-release}"
  local docker_apt_source_file="${2:-/etc/apt/sources.list.d/docker.list}"
  local docker_apt_key_file="${3:-/etc/apt/keyrings/docker.gpg}"
  local docker_apt_backup_dir="${4:-/var/tmp}"

  if command -v docker >/dev/null 2>&1; then
    docker_installed=true
  fi

  if docker_apt_repository=$(detect_docker_apt_repository "$os_release_file"); then
    read -r docker_apt_distro docker_apt_codename <<<"$docker_apt_repository"
    if ! docker_apt_architecture=$(dpkg --print-architecture) || [[ -z "$docker_apt_architecture" ]]; then
      echo "❌ Could not determine the host's Debian package architecture." >&2
      return 1
    fi

    # A previous version wrote Debian's codename under the Ubuntu URI. Remove that exact
    # broken entry before the first apt update, even if Docker was installed afterward.
    if ! quarantine_legacy_docker_apt_source "$docker_apt_distro" "$docker_apt_codename" \
      "$docker_apt_architecture" "$docker_apt_source_file" "$docker_apt_key_file" "$docker_apt_backup_dir" >/dev/null; then
      return 1
    fi
  elif [[ "$docker_installed" != true ]]; then
    echo "❌ Automatic setup supports Debian and Ubuntu hosts with a release codename." >&2
    echo "Install Docker and Compose manually on other systems." >&2
    return 1
  fi
  os_description=Linux
  if [[ -r "$os_release_file" ]]; then
    os_description=$(. "$os_release_file" && printf '%s' "${PRETTY_NAME:-Linux}") || os_description=Linux
  fi

  if [[ "$docker_installed" != true ]]; then
    if ! docker_apt_source_status=$(existing_docker_apt_source "$docker_apt_distro" "$docker_apt_codename" \
      "$docker_apt_architecture" "$docker_apt_source_file" "$docker_apt_key_file"); then
      return 1
    fi
  fi

  # Friendly welcome
  echo "🧱 Welcome to the Formbricks Setup Script"
  echo ""
  echo "🛸 Fasten your seatbelts! We're setting up your Formbricks environment on your $os_description server."
  echo ""

  # Update package list
  echo "🔄 Updating your package list."
  if ! sudo apt-get -o APT::Update::Error-Mode=any update; then
    echo "❌ Could not update the host package list. Resolve the apt error above and rerun the installer." >&2
    return 1
  fi

  # Install dependencies
  echo "📦 Installing the necessary dependencies."
  sudo apt-get install -y \
    ca-certificates \
    curl \
    jq

  # Reuse an existing Docker installation instead of replacing it implicitly.
  if [[ "$docker_installed" == true ]]; then
    echo "✅ Docker is already installed."
  else
    # Remove old Docker packages only when Docker is not installed at all.
    echo "⚠️ Legacy Docker-related packages may conflict with Docker CE."
    echo "These packages can also be used outside Docker, so they will only be removed with your consent."
    read -p "Remove legacy packages (docker/docker-engine/docker.io/containerd/runc)? [y/N] " remove_legacy_docker_pkgs
    remove_legacy_docker_pkgs=$(echo "$remove_legacy_docker_pkgs" | tr '[:upper:]' '[:lower:]')
    if [[ "$remove_legacy_docker_pkgs" == "y" || "$remove_legacy_docker_pkgs" == "yes" ]]; then
      echo "🧹 Removing old Docker installations."
      sudo apt-get remove docker docker-engine docker.io containerd runc >/dev/null 2>&1 || true
    else
      echo "⏭️ Skipping legacy package removal."
      echo "If Docker installation fails due to conflicting packages, rerun the script and allow the removal step."
    fi

    if [[ "$docker_apt_source_status" == create ]]; then
      echo "📦 Installing Docker-specific dependencies."
      sudo apt-get install -y gnupg

      echo "🔑 Adding Docker's official GPG key and setting up the stable repository."
      setup_docker_apt_repository "$docker_apt_distro" "$docker_apt_codename" "$docker_apt_architecture" \
        "$docker_apt_source_file" "$docker_apt_key_file"
    else
      echo "✅ Reusing the existing Docker apt repository."
    fi

    # Install Docker only when it is not already present on the system.
    echo "🐳 Installing Docker."
    sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

    # Test Docker installation.
    echo "🚀 Testing your Docker installation."
    if docker --version >/dev/null 2>&1; then
      echo "🎉 Docker is installed!"
    else
      echo "❌ Docker is not installed. Please install Docker before proceeding."
      exit 1
    fi
  fi

  if ! configure_formbricks_docker_command; then
    echo "❌ Docker is installed, but the daemon is not reachable."
    echo "Please start or fix Docker and rerun this script."
    echo "To avoid modifying an existing Docker setup without your consent, this script will not remove or reinstall Docker automatically."
    exit 1
  fi
  echo "✅ Docker daemon is reachable. Reusing the existing Docker installation."

  if ! run_formbricks_docker_compose version >/dev/null 2>&1; then
    echo "❌ Docker Compose is not available on this system."
    echo "Please install Docker Compose or upgrade Docker so 'docker compose' works, then rerun this script."
    exit 1
  fi
  echo "✅ Docker Compose is available."

  # Adding your user to the Docker group
  echo "🐳 Adding your user to the Docker group to avoid using sudo with docker commands."
  sudo groupadd docker >/dev/null 2>&1 || true
  sudo usermod -aG docker $USER >/dev/null 2>&1

  echo "🎉 Hooray! Docker is all set and ready to go. You're now ready to run your Formbricks instance!"

  mkdir -p formbricks && cd formbricks
  echo "📁 Created Formbricks Quickstart directory at ./formbricks."

  existing_postgres_password=""
  if [ -f ".env" ] || [ -f "docker-compose.yml" ]; then
    if ! existing_postgres_password=$(read_existing_postgres_password ".env" "docker-compose.yml"); then
      echo "Set POSTGRES_PASSWORD in .env manually, then rerun this script."
      exit 1
    fi
  fi
  # Read before docker-compose.yml is downloaded again below, which drops the secrets this install wrote into it.
  if ! read_existing_install_secrets "docker-compose.yml" ".env"; then
    echo "Fix docker-compose.yml so that \`docker compose config\` renders it, then rerun this script."
    exit 1
  fi

  # Ask the user for their domain name (recommend surveys subdomain)
  echo "🔗 Please enter your app domain (e.g., surveys.example.com). 🚨 Do NOT enter the protocol (http/https):"
  read domain_name

  echo "🔗 Do you want us to set up an HTTPS certificate for you? [Y/n]"
  read https_setup
  https_setup=$(echo "$https_setup" | tr '[:upper:]' '[:lower:]')

  # Set default value for HTTPS setup
  if [[ -z $https_setup ]]; then
    https_setup="y"
  fi

  if [[ $https_setup == "y" ]]; then
    echo "🔗 Please make sure that the domain points to the server's IP address and that ports 80 & 443 are open in your server's firewall. Is everything set up? [Y/n]"
    read dns_setup
    dns_setup=$(echo "$dns_setup" | tr '[:upper:]' '[:lower:]')

    # Set default value for DNS setup
    if [[ -z $dns_setup ]]; then
      dns_setup="y"
    fi

    if [[ $dns_setup == "y" ]]; then
      echo "💡 Please enter your email address for the SSL certificate:"
      read email_address

      echo "🔗 Do you want to enforce HTTPS (HSTS)? [Y/n]"
      read hsts_enabled
      hsts_enabled=$(echo "$hsts_enabled" | tr '[:upper:]' '[:lower:]')

      #  Set default value for HSTS
      if [[ -z $hsts_enabled ]]; then
        hsts_enabled="y"
      fi

    else
      echo "❌ Ports 80 & 443 are not open. We can't help you in providing the SSL certificate."
      https_setup="n"
      hsts_enabled="n"
    fi
  else
    https_setup="n"
    hsts_enabled="n"
  fi

  # Ask for HSTS configuration for HTTPS redirection if custom certificate is used
  if [[ $https_setup == "n" ]]; then
    echo "You have chosen not to set up HTTPS certificate for your domain. Please make sure to set up HTTPS on your own. You can refer to the Formbricks documentation(https://formbricks.com/docs/self-hosting/custom-ssl) for more information."

    echo "🔗 Do you want to enforce HTTPS (HSTS)? [Y/n]"
    read hsts_enabled
    hsts_enabled=$(echo "$hsts_enabled" | tr '[:upper:]' '[:lower:]')

    #  Set default value for HSTS
    if [[ -z $hsts_enabled ]]; then
      hsts_enabled="y"
    fi
  fi

  # Installing Traefik
  echo "🚗 Configuring Traefik..."

  write_traefik_config traefik.yaml "$hsts_enabled" "$https_setup" "$email_address"

  cat <<EOT >traefik-dynamic.yaml
# configuring min TLS version
tls:
  options:
    default:
      minVersion: VersionTLS12
      cipherSuites:
        # TLS 1.2 strong ciphers
        - TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384
        - TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256
        - TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305
        - TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384
        - TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
        - TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305
        - TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256
        - TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256
        # TLS 1.3 ciphers are not configurable in Traefik; they are enabled by default
      curvePreferences:
        - CurveP521
        - CurveP384
      sniStrict: true
      alpnProtocols:
        - h2
        - http/1.1
        - acme-tls/1
EOT

  echo "💡 Created traefik.yaml and traefik-dynamic.yaml file."

  if [[ $https_setup == "y" ]]; then
    touch acme.json
    chmod 600 acme.json
    echo "💡 Created acme.json file with correct permissions."
  fi

  # Prompt for email service setup
  read -p "📧 Do you want to set up the email service? You will need SMTP credentials for the same! [y/N]" email_service
  email_service=$(echo "$email_service" | tr '[:upper:]' '[:lower:]')

  # Set default value for email service setup
  if [[ -z $email_service ]]; then
    email_service="n"
  fi

  if [[ $email_service == "y" ]]; then
    echo "Please provide the following email service details: "

    echo -n "Enter your SMTP configured Email ID: "
    read mail_from

    echo -n "Enter your SMTP configured Email Name: "
    read mail_from_name

    echo -n "Enter your SMTP Host URL: "
    read smtp_host

    echo -n "Enter your SMTP Host Port: "
    read smtp_port

    echo -n "Enter your SMTP username: "
    read smtp_user

    read -s -p "Enter your SMTP password: " smtp_password; echo "***"

    echo -n "Enable Authenticated SMTP? Enter 1 for yes and 0 for no(default is 1): "
    read smtp_authenticated

    echo -n "Enable Secure SMTP (use SSL)? Enter 1 for yes and 0 for no: "
    read smtp_secure_enabled

  else
    mail_from=""
    mail_from_name=""
    smtp_host=""
    smtp_port=""
    smtp_user=""
    smtp_password=""
    smtp_authenticated=1
    smtp_secure_enabled=0
  fi

  # Prompt for file upload setup
  echo ""
  echo "📁 Do you want to configure file uploads?"
  echo "   If you skip this, the following features will be disabled:"
  echo "   - Adding images to surveys (e.g., in questions or as background)"
  echo "   - 'File Upload' and 'Picture Selection' question types"
  echo "   - Workspace logos"
  echo "   - Custom organization logo in emails"
  read -p "Configure file uploads now? [Y/n] " configure_uploads
  configure_uploads=$(echo "$configure_uploads" | tr '[:upper:]' '[:lower:]')
  if [[ -z $configure_uploads ]]; then configure_uploads="y"; fi

  if [[ $configure_uploads == "y" ]]; then
    # Storage choice: External S3 vs bundled RustFS
    read -p "🗄️  Do you want to use an external S3-compatible storage (AWS S3/DO Spaces/etc.)? [y/N] " use_external_s3
    use_external_s3=$(echo "$use_external_s3" | tr '[:upper:]' '[:lower:]')
    if [[ -z $use_external_s3 ]]; then use_external_s3="n"; fi

    if [[ $use_external_s3 == "y" ]]; then
      echo "🔧 Enter S3 configuration (leave Endpoint empty for AWS S3):"
      read -p "   S3 Access Key: " ext_s3_access_key
      read -s -p "   S3 Secret Key: " ext_s3_secret_key; echo "***"
      read -p "   S3 Region (e.g., us-east-1): " ext_s3_region
      read -p "   S3 Bucket Name: " ext_s3_bucket
      read -p "   S3 Endpoint URL (leave empty if you are using AWS S3, otherwise please enter the endpoint URL of the third party S3 compatible storage service): " ext_s3_endpoint
      
      rustfs_storage="n"
    else
      rustfs_storage="y"
      default_files_domain="files.$domain_name"
      read -p "🔗 Enter the files subdomain for object storage (e.g., $default_files_domain): " files_domain
      if [[ -z $files_domain ]]; then files_domain="$default_files_domain"; fi

      if ! prepare_rustfs_credentials ".env"; then
        exit 1
      fi
      rustfs_bucket_name="formbricks-uploads"
      rustfs_policy_name="formbricks-policy"
      
      echo "✅ RustFS will be configured with:"
      echo "   S3 Access Key (least privilege): $rustfs_service_user"
      echo "   Bucket: $rustfs_bucket_name"
    fi
  else
    rustfs_storage="n"
    use_external_s3="n"
    echo "⚠️ File uploads are disabled. Proceeding without S3-compatible storage configuration."
  fi

  echo "📥 Downloading docker-compose.yml from Formbricks GitHub repository..."
  curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/formbricks/formbricks/stable/docker/docker-compose.yml
  echo "📥 Downloading AuthZed database bootstrap helper..."
  authzed_bootstrap_commit="10d5ad908491a8a818aef3c6ada91fa4fdc30b03"
  authzed_bootstrap_sha256="70975701cdf0dcffef5d3573a7514360e87428bb07cc4bfb4dbf47ae0c2e93a5"
  curl -fsSL -o authzed-postgres-bootstrap.sh \
    "https://raw.githubusercontent.com/formbricks/formbricks/${authzed_bootstrap_commit}/docker/authzed-postgres-bootstrap.sh"
  printf '%s  %s\n' "$authzed_bootstrap_sha256" authzed-postgres-bootstrap.sh | sha256sum --check --status -
  chmod 700 authzed-postgres-bootstrap.sh
  mkdir -p cube/schema
  echo "📥 Downloading Cube.js configuration for XM Suite v5 analytics..."
  for cube_file in "${bundled_cube_files[@]}"; do
    curl -fsSL -o "$cube_file" "$stable_docker_files_url/$cube_file"
  done

  echo "🚙 Updating docker-compose.yml with your custom inputs..."
  sed -i "/WEBAPP_URL:/s|WEBAPP_URL:.*|WEBAPP_URL: \"https://$domain_name\"|" docker-compose.yml
  sed -i "/BETTER_AUTH_URL:/s|BETTER_AUTH_URL:.*|BETTER_AUTH_URL: \"https://$domain_name\"|" docker-compose.yml
  sed -i "/NEXTAUTH_URL:/s|NEXTAUTH_URL:.*|NEXTAUTH_URL: \"https://$domain_name\"|" docker-compose.yml

  if ! write_install_secrets "docker-compose.yml" ".env" "$existing_postgres_password"; then
    exit 1
  fi

  if [[ -n $mail_from ]]; then
    sed -i "s|# MAIL_FROM:|MAIL_FROM: \"$mail_from\"|" docker-compose.yml
    sed -i "s|# MAIL_FROM_NAME:|MAIL_FROM_NAME: \"$mail_from_name\"|" docker-compose.yml
    sed -i "s|# SMTP_HOST:|SMTP_HOST: \"$smtp_host\"|" docker-compose.yml
    sed -i "s|# SMTP_PORT:|SMTP_PORT: \"$smtp_port\"|" docker-compose.yml
    sed -i "s|# SMTP_SECURE_ENABLED:|SMTP_SECURE_ENABLED: $smtp_secure_enabled|" docker-compose.yml
    sed -i "s|# SMTP_USER:|SMTP_USER: \"$smtp_user\"|" docker-compose.yml
    sed -i "s|# SMTP_PASSWORD:|SMTP_PASSWORD: \"$smtp_password\"|" docker-compose.yml
    sed -i "s|# SMTP_AUTHENTICATED:|SMTP_AUTHENTICATED: $smtp_authenticated|" docker-compose.yml
  fi

  if [[ $use_external_s3 == "y" ]]; then
    echo "🚗 Configuring external S3..."
    sed -i "s|# S3_ACCESS_KEY:|S3_ACCESS_KEY: \"$ext_s3_access_key\"|" docker-compose.yml
    sed -i "s|# S3_SECRET_KEY:|S3_SECRET_KEY: \"$ext_s3_secret_key\"|" docker-compose.yml
    sed -i "s|# S3_REGION:|S3_REGION: \"$ext_s3_region\"|" docker-compose.yml
    sed -i "s|# S3_BUCKET_NAME:|S3_BUCKET_NAME: \"$ext_s3_bucket\"|" docker-compose.yml
    if [[ -n $ext_s3_endpoint ]]; then
      sed -i "s|# S3_ENDPOINT_URL:|S3_ENDPOINT_URL: \"$ext_s3_endpoint\"|" docker-compose.yml
      # Ensure S3_FORCE_PATH_STYLE is enabled for S3-compatible endpoints
      sed -E -i 's|^([[:space:]]*)#?[[:space:]]*S3_FORCE_PATH_STYLE:[[:space:]]*.*$|\1S3_FORCE_PATH_STYLE: 1|' docker-compose.yml
    else
      # Comment out S3_FORCE_PATH_STYLE for native AWS S3
      sed -E -i 's|^([[:space:]]*)#?[[:space:]]*S3_FORCE_PATH_STYLE:[[:space:]]*.*$|\1# S3_FORCE_PATH_STYLE:|' docker-compose.yml
    fi
    echo "🚗 External S3 configuration updated successfully!"
  elif [[ $rustfs_storage == "y" ]]; then
    echo "🚗 Configuring bundled RustFS..."
    write_rustfs_env_file ".env"
    sed -i 's|# S3_ACCESS_KEY:|S3_ACCESS_KEY: "${FORMBRICKS_RUSTFS_SERVICE_USER}"|' docker-compose.yml
    sed -i 's|# S3_SECRET_KEY:|S3_SECRET_KEY: "${FORMBRICKS_RUSTFS_SERVICE_PASSWORD}"|' docker-compose.yml
    sed -i 's|# S3_REGION:|S3_REGION: "${FORMBRICKS_RUSTFS_REGION}"|' docker-compose.yml
    sed -i 's|# S3_BUCKET_NAME:|S3_BUCKET_NAME: "${FORMBRICKS_RUSTFS_BUCKET_NAME}"|' docker-compose.yml
    if [[ $https_setup == "y" ]]; then
      sed -i "s|# S3_ENDPOINT_URL:|S3_ENDPOINT_URL: \"https://$files_domain\"|" docker-compose.yml
    else
      sed -i "s|# S3_ENDPOINT_URL:|S3_ENDPOINT_URL: \"http://$files_domain\"|" docker-compose.yml
    fi
    # Ensure S3_FORCE_PATH_STYLE is enabled for RustFS
    sed -E -i 's|^([[:space:]]*)#?[[:space:]]*S3_FORCE_PATH_STYLE:[[:space:]]*.*$|\1S3_FORCE_PATH_STYLE: 1|' docker-compose.yml
    echo "🚗 RustFS S3 configuration updated successfully!"
  fi

  # Step 1: Add Traefik labels to formbricks service
  if ! add_formbricks_traefik_labels "docker-compose.yml" "$domain_name" "$hsts_enabled" "$https_setup"; then
    exit 1
  fi

  # Step 1a: Traefik is now the only way in, so publish the app's own port on the host's loopback only.
  if ! bind_formbricks_port_to_loopback "docker-compose.yml"; then
    exit 1
  fi
  warn_if_docker_exposes_loopback_ports "${formbricks_docker_command[@]}"
  # Give the Compose network IPv6, so IPv6 visitors reach Traefik with their own address. Skipped when the host or
  # Docker cannot do it, and a failure leaves the file as it was, so neither stops the install.
  if can_enable_compose_ipv6 "${formbricks_docker_command[@]}"; then
    enable_compose_ipv6 "docker-compose.yml" || true
  fi

  # Step 1b: Add FeedbackRecords gateway labels to the Hub service.
  awk -v domain_name="$domain_name" -v hsts_enabled="$hsts_enabled" -v https_setup="$https_setup" '
BEGIN { in_hub = 0; inserted = 0 }
/^  hub:/ { in_hub = 1 }
in_hub && /^  [A-Za-z0-9_-]+:/ && !/^  hub:/ { in_hub = 0 }
{
    if (in_hub && !inserted && $0 ~ /^    environment:/) {
        print "    labels:"
        print "      - \"traefik.enable=true\""
        print "      - \"traefik.http.services.feedback-records-hub.loadbalancer.server.port=8080\""
        print "      - \"traefik.http.routers.feedback-records-v3.rule=Host(`" domain_name "`) && PathPrefix(`/api/v3/feedbackRecords`)\""
        print "      - \"traefik.http.routers.feedback-records-v3.entrypoints=websecure\""
        print "      - \"traefik.http.routers.feedback-records-v3.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.feedback-records-v3.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.feedback-records-v3.service=feedback-records-hub\""
        print "      - \"traefik.http.routers.feedback-records-v3.priority=100\""
        print "      - \"traefik.http.routers.feedback-records-v3.middlewares=feedback-records-auth,feedback-records-v3-rewrite,feedback-records-hub-headers\""
        print "      - \"traefik.http.routers.feedback-records-sdk.rule=Host(`" domain_name "`) && PathPrefix(`/v1/feedback-records`)\""
        print "      - \"traefik.http.routers.feedback-records-sdk.entrypoints=websecure\""
        print "      - \"traefik.http.routers.feedback-records-sdk.tls=true\""
        if (https_setup == "y") {
            print "      - \"traefik.http.routers.feedback-records-sdk.tls.certresolver=default\""
        }
        print "      - \"traefik.http.routers.feedback-records-sdk.service=feedback-records-hub\""
        print "      - \"traefik.http.routers.feedback-records-sdk.priority=100\""
        print "      - \"traefik.http.routers.feedback-records-sdk.middlewares=feedback-records-auth,feedback-records-hub-headers\""
        if (hsts_enabled != "y") {
            print "      - \"traefik.http.routers.feedback-records-v3-http.rule=Host(`" domain_name "`) && PathPrefix(`/api/v3/feedbackRecords`)\""
            print "      - \"traefik.http.routers.feedback-records-v3-http.entrypoints=web\""
            print "      - \"traefik.http.routers.feedback-records-v3-http.service=feedback-records-hub\""
            print "      - \"traefik.http.routers.feedback-records-v3-http.priority=100\""
            print "      - \"traefik.http.routers.feedback-records-v3-http.middlewares=feedback-records-auth,feedback-records-v3-rewrite,feedback-records-hub-headers\""
            print "      - \"traefik.http.routers.feedback-records-sdk-http.rule=Host(`" domain_name "`) && PathPrefix(`/v1/feedback-records`)\""
            print "      - \"traefik.http.routers.feedback-records-sdk-http.entrypoints=web\""
            print "      - \"traefik.http.routers.feedback-records-sdk-http.service=feedback-records-hub\""
            print "      - \"traefik.http.routers.feedback-records-sdk-http.priority=100\""
            print "      - \"traefik.http.routers.feedback-records-sdk-http.middlewares=feedback-records-auth,feedback-records-hub-headers\""
        }
        print "      - \"traefik.http.middlewares.feedback-records-auth.forwardauth.address=http://formbricks:3000/api/traefik-auth/feedback-records\""
        print "      - \"traefik.http.middlewares.feedback-records-auth.forwardauth.forwardbody=true\""
        print "      - \"traefik.http.middlewares.feedback-records-auth.forwardauth.maxbodysize=1048576\""
        print "      - \"traefik.http.middlewares.feedback-records-auth.forwardauth.preserverequestmethod=true\""
        print "      - \"traefik.http.middlewares.feedback-records-v3-rewrite.replacepathregex.regex=^/api/v3/feedbackRecords(.*)\""
        print "      - \"traefik.http.middlewares.feedback-records-v3-rewrite.replacepathregex.replacement=/v1/feedback-records$${1}\""
        print "      - \"traefik.http.middlewares.feedback-records-hub-headers.headers.customrequestheaders.Authorization=Bearer ${HUB_API_KEY}\""
        print "      - \"traefik.http.middlewares.feedback-records-hub-headers.headers.customrequestheaders.X-API-Key=\""
        print "      - \"traefik.http.middlewares.feedback-records-hub-headers.headers.customrequestheaders.Cookie=\""
        inserted = 1
    }
    print
}
' docker-compose.yml >tmp.yml && mv tmp.yml docker-compose.yml

  # Step 2: Ensure formbricks waits for rustfs-init to complete successfully (mapping depends_on)
  if [[ $rustfs_storage == "y" ]]; then
    # Remove any existing simple depends_on list and replace with mapping
    awk '
      BEGIN{in_fb=0; removing=0}
      /^  formbricks:/ {in_fb=1}
      in_fb && /^    depends_on:/ {removing=1; next}
      in_fb && removing && /^    [A-Za-z0-9_-]+:/ {removing=0}
      /^  [A-Za-z0-9_-]+:/ && !/^  formbricks:/ {in_fb=0}
      { if(!removing) print }
    ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml

    awk '
      BEGIN{in_fb=0; inserted=0}
      /^  formbricks:/ {in_fb=1}
      /^  [A-Za-z0-9_-]+:/ && !/^  formbricks:/ {in_fb=0}
      {
        print
        if (in_fb && !inserted && $0 ~ /^    image:/) {
          print "    depends_on:"
          print "      postgres:"
          print "        condition: service_started"
          print "      redis:"
          print "        condition: service_started"
          print "      rustfs-init:"
          print "        condition: service_completed_successfully"
          inserted=1
        }
      }
    ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml
  fi

  # Step 3: Build service snippets and inject them BEFORE the volumes section (non-destructive: skip if service exists)
  services_snippet_file="services_snippet.yml"
  : > "$services_snippet_file"

  insert_traefik="y"
  if grep -q "^  traefik:" docker-compose.yml; then insert_traefik="n"; fi

  if [[ $rustfs_storage == "y" ]]; then
    rustfs_cors_origin="https://$domain_name"
    if [[ $https_setup != "y" ]]; then
      rustfs_cors_origin="http://$domain_name"
    fi

    insert_rustfs_perms="y"; insert_rustfs="y"; insert_rustfs_init="y"
    if grep -q "^  rustfs-perms:" docker-compose.yml; then insert_rustfs_perms="n"; fi
    if grep -q "^  rustfs:" docker-compose.yml; then insert_rustfs="n"; fi
    if grep -q "^  rustfs-init:" docker-compose.yml; then insert_rustfs_init="n"; fi

    if [[ $insert_rustfs_perms == "y" ]]; then
      cat >> "$services_snippet_file" << EOF

  rustfs-perms:
    image: busybox:1.36.1
    user: "0:0"
    command: ["sh", "-c", "mkdir -p /data && chown -R 10001:10001 /data"]
    volumes:
      - rustfs-data:/data
EOF
    fi

    if [[ $insert_rustfs == "y" ]]; then
      cat >> "$services_snippet_file" << EOF
  rustfs:
    restart: always
    image: rustfs/rustfs:1.0.0-rc.2@sha256:7d6d361c49c08d427250fb59aae5d78df83d644c3405d9ccf4b21cda0b0692d0
    depends_on:
      rustfs-perms:
        condition: service_completed_successfully
    command: /data
    environment:
      RUSTFS_ACCESS_KEY: "\${FORMBRICKS_RUSTFS_ADMIN_USER}"
      RUSTFS_SECRET_KEY: "\${FORMBRICKS_RUSTFS_ADMIN_PASSWORD}"
      RUSTFS_ADDRESS: ":9000"
    volumes:
      - rustfs-data:/data
    labels:
      - "traefik.enable=true"
      # S3 API on files subdomain
      - "traefik.http.routers.rustfs-s3.rule=Host(\`$files_domain\`)"
      - "traefik.http.routers.rustfs-s3.entrypoints=websecure"
      - "traefik.http.routers.rustfs-s3.tls=true"
      - "traefik.http.routers.rustfs-s3.tls.certresolver=default"
      - "traefik.http.routers.rustfs-s3.service=rustfs-s3"
      - "traefik.http.services.rustfs-s3.loadbalancer.server.port=9000"
      # CORS and rate limit (adjust origins if needed)
      - "traefik.http.routers.rustfs-s3.middlewares=rustfs-cors,rustfs-ratelimit"
      - "traefik.http.middlewares.rustfs-cors.headers.accesscontrolallowmethods=GET,PUT,POST,DELETE,HEAD,OPTIONS"
      - "traefik.http.middlewares.rustfs-cors.headers.accesscontrolallowheaders=*"
      - "traefik.http.middlewares.rustfs-cors.headers.accesscontrolalloworiginlist=https://$domain_name"
      - "traefik.http.middlewares.rustfs-cors.headers.accesscontrolmaxage=100"
      - "traefik.http.middlewares.rustfs-cors.headers.addvaryheader=true"
      - "traefik.http.middlewares.rustfs-ratelimit.ratelimit.average=100"
      - "traefik.http.middlewares.rustfs-ratelimit.ratelimit.burst=200"
EOF
    fi

    if [[ $insert_rustfs_init == "y" ]]; then
      cat >> "$services_snippet_file" << EOF
  rustfs-init:
    image: rustfs/rc:v0.1.36@sha256:ab024bfebee49a750ce886b4c70963ccd9ddaa03f491704a90710641d7a26699
    depends_on:
      - rustfs
    environment:
      RUSTFS_ADMIN_USER: "\${FORMBRICKS_RUSTFS_ADMIN_USER}"
      RUSTFS_ADMIN_PASSWORD: "\${FORMBRICKS_RUSTFS_ADMIN_PASSWORD}"
      RUSTFS_SERVICE_USER: "\${FORMBRICKS_RUSTFS_SERVICE_USER}"
      RUSTFS_SERVICE_PASSWORD: "\${FORMBRICKS_RUSTFS_SERVICE_PASSWORD}"
      RUSTFS_BUCKET_NAME: "\${FORMBRICKS_RUSTFS_BUCKET_NAME}"
      RUSTFS_POLICY_NAME: "\${FORMBRICKS_RUSTFS_POLICY_NAME}"
      RUSTFS_CORS_ALLOWED_ORIGINS: "$rustfs_cors_origin"
    entrypoint: ["/bin/sh", "/tmp/rustfs-init.sh"]
    volumes:
      - ./rustfs-init.sh:/tmp/rustfs-init.sh:ro
EOF
    fi

    if [[ $insert_traefik == "y" ]]; then
      cat >> "$services_snippet_file" << EOF
  traefik:
    image: "${traefik_image}"
    restart: always
    container_name: "traefik"
    depends_on:
      - formbricks
      - hub
      - rustfs
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./traefik.yaml:/traefik.yaml
      - ./traefik-dynamic.yaml:/traefik-dynamic.yaml
      - ./acme.json:/acme.json
      - /var/run/docker.sock:/var/run/docker.sock:ro
EOF
    fi

    # Downgrade RustFS router to plain HTTP when HTTPS is not configured
    if [[ $https_setup != "y" ]]; then
      sed -i 's/traefik.http.routers.rustfs-s3.entrypoints=websecure/traefik.http.routers.rustfs-s3.entrypoints=web/' "$services_snippet_file"
      sed -i '/traefik.http.routers.rustfs-s3.tls=true/d' "$services_snippet_file"
      sed -i '/traefik.http.routers.rustfs-s3.tls.certresolver=default/d' "$services_snippet_file"
      sed -i "s|accesscontrolalloworiginlist=https://$domain_name|accesscontrolalloworiginlist=http://$domain_name|" "$services_snippet_file"
    fi
  else
    if [[ $insert_traefik == "y" ]]; then
      cat > "$services_snippet_file" << EOF

  traefik:
    image: "${traefik_image}"
    restart: always
    container_name: "traefik"
    depends_on:
      - formbricks
      - hub
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./traefik.yaml:/traefik.yaml
      - ./traefik-dynamic.yaml:/traefik-dynamic.yaml
      - ./acme.json:/acme.json
      - /var/run/docker.sock:/var/run/docker.sock:ro
EOF
    else
      : > "$services_snippet_file"
    fi
  fi

  awk '
  {
    print
    if ($0 ~ /^services:$/ && !inserted) {
      while ((getline line < "services_snippet.yml") > 0) print line
      close("services_snippet.yml")
      inserted = 1
    }
  }
  ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml

  rm -f "$services_snippet_file"

  # Ensure required volumes exist without removing user-defined volumes
  if grep -q '^volumes:' docker-compose.yml; then
    # Ensure postgres
    if ! awk '/^volumes:/{invol=1; next} invol && (/^[^[:space:]]/ || NF==0){invol=0} invol{ if($1=="postgres:") found=1 } END{ exit(found?0:1) }' docker-compose.yml; then
      awk '
        /^volumes:/ { print; invol=1; next }
        invol && /^[^[:space:]]/ { if(!added){ print "  postgres:"; print "    driver: local"; added=1 } ; invol=0 }
        { print }
        END { if (invol && !added) { print "  postgres:"; print "    driver: local" } }
      ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml
    fi
    # Ensure redis
    if ! awk '/^volumes:/{invol=1; next} invol && (/^[^[:space:]]/ || NF==0){invol=0} invol{ if($1=="redis:") found=1 } END{ exit(found?0:1) }' docker-compose.yml; then
      awk '
        /^volumes:/ { print; invol=1; next }
        invol && /^[^[:space:]]/ { if(!added){ print "  redis:"; print "    driver: local"; added=1 } ; invol=0 }
        { print }
        END { if (invol && !added) { print "  redis:"; print "    driver: local" } }
      ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml
    fi
    # Ensure rustfs-data if needed
    if [[ $rustfs_storage == "y" ]]; then
      if ! awk '/^volumes:/{invol=1; next} invol && (/^[^[:space:]]/ || NF==0){invol=0} invol{ if($1=="rustfs-data:") found=1 } END{ exit(found?0:1) }' docker-compose.yml; then
        awk '
          /^volumes:/ { print; invol=1; next }
          invol && /^[^[:space:]]/ { if(!added){ print "  rustfs-data:"; print "    driver: local"; added=1 } ; invol=0 }
          { print }
          END { if (invol && !added) { print "  rustfs-data:"; print "    driver: local" } }
        ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml
      fi
    fi
  else
    {
      echo ""
      echo "volumes:"
      echo "  postgres:"
      echo "    driver: local"
      echo "  redis:"
      echo "    driver: local"
      if [[ $rustfs_storage == "y" ]]; then
        echo "  rustfs-data:"
        echo "    driver: local"
      fi
    } >> docker-compose.yml
  fi

  # Create rustfs-init script outside heredoc to avoid variable expansion issues
  if [[ $rustfs_storage == "y" ]]; then
    write_rustfs_init_script "rustfs-init.sh"
  fi

  # Runs through the Docker command preflight chose: the docker group added above only applies to new logins.
  start_formbricks_stack

  echo "🔗 To edit more variables and deeper config, go to the formbricks/docker-compose.yml, edit the file, and restart the container!"

  echo "🚨 Make sure you have set up the DNS records as well as inbound rules for the domain name and IP address of this instance."
  echo ""

  if [[ $rustfs_storage == "y" ]]; then
    echo "🗄️  RustFS Storage Setup Complete:"
    echo "   • Bucket: $rustfs_bucket_name (✅ created and secured)"
    echo "   • Generated credentials stored in ./formbricks/.env (permissions set to 600)"
    echo ""
  fi

  echo "🎉 All done! Please setup your Formbricks instance by visiting your domain at https://$domain_name. You can check the status of Formbricks & Traefik with './formbricks.sh status'."
}

uninstall_formbricks() {
  echo "🗑️ Preparing to Uninstalling Formbricks..."
  read -p "Are you sure you want to uninstall Formbricks? This will delete all the data associated with it! (yes/no): " uninstall_confirmation
  uninstall_confirmation=$(echo "$uninstall_confirmation" | tr '[:upper:]' '[:lower:]')
  if [[ $uninstall_confirmation == "yes" ]]; then
    cd formbricks
    sudo docker compose down
    cd ..
    sudo rm -rf formbricks
    echo "🛑 Formbricks uninstalled successfully!"
  else
    echo "❌ Uninstalling Formbricks has been cancelled."
  fi
}

stop_formbricks() {
  echo "🛑 Stopping Formbricks..."
  cd formbricks
  sudo docker compose down
  echo "🎉 Formbricks instance stopped successfully!"
}

# Whether the .env next to a Compose file sets COMPOSE_FILE, which changes which files `docker compose` loads, so
# the file a step would change may not be in the project at all. Compose accepts both `=` and `:` there.
env_sets_compose_file() {
  local env_file
  env_file="$(dirname "$1")/.env"
  [[ -f "$env_file" ]] && grep -qE '^[[:space:]]*(export[[:space:]]+)?COMPOSE_FILE[[:space:]]*[=:]' "$env_file"
}

# Whether `docker compose`, run in a Compose file's directory with no -f, loads that file: it takes the first of
# these names that exists, so a compose.yaml beside docker-compose.yml is the project and docker-compose.yml is not.
compose_loads_file() {
  local dir name
  dir="$(dirname "$1")"
  for name in compose.yaml compose.yml docker-compose.yml docker-compose.yaml; do
    if [[ -f "$dir/$name" ]]; then
      [[ "$name" == "$(basename "$1")" ]]
      return
    fi
  done
  return 1
}

# The override files `docker compose` loads next to a Compose file, in the order it looks for them.
COMPOSE_OVERRIDE_NAMES=(compose.override.yml compose.override.yaml docker-compose.override.yml docker-compose.override.yaml)

# The override file `docker compose` loads next to a Compose file: the first of COMPOSE_OVERRIDE_NAMES that exists.
# Prints nothing when there is none.
compose_override_file() {
  local dir name
  dir="$(dirname "$1")"
  for name in "${COMPOSE_OVERRIDE_NAMES[@]}"; do
    if [[ "$dir" != "." ]]; then
      name="$dir/$name"
    fi
    if [[ -f "$name" ]]; then
      echo "$name"
      return
    fi
  done
}

# Renders the Compose project exactly as the update's own `docker compose` commands load it: from the file's
# directory with no -f, so Compose itself picks the files (an override, or COMPOSE_FILE from .env). Extra
# arguments go to `config` (e.g. `--format json formbricks`).
render_compose_project() {
  local compose_dir
  compose_dir="$(dirname "$1")"
  shift
  (cd "$compose_dir" && sudo docker compose config "$@")
}

# Puts rewritten Compose files in place as one transaction: each original is backed up before it is replaced, and
# if a step fails, the files already replaced are restored. Arguments: one <target> <temp> <backup> triple per file.
# Returns 1 on failure, or 2 when a restore failed too and a file must be restored by hand.
replace_compose_files() {
  local triples=("$@")
  local i j failure placed=()

  for ((i = 0; i < ${#triples[@]}; i += 3)); do
    failure=""
    # Copied beside the backup and renamed onto it, so a backup cut short is never taken for a whole one.
    if ! { cp -p "${triples[i]}" "${triples[i + 2]}.tmp" && mv -f "${triples[i + 2]}.tmp" "${triples[i + 2]}"; }; then
      rm -f "${triples[i + 2]}.tmp"
      failure="back up"
    elif ! put_compose_rewrite_in_place "${triples[i]}" "${triples[i + 1]}" "${triples[i + 2]}"; then
      failure="write"
    fi
    if [[ -n "$failure" ]]; then
      echo "❌ Could not $failure ${triples[i]}."
      for ((j = 0; j < ${#triples[@]}; j += 3)); do rm -f "${triples[j + 1]}"; done
      restore_compose_files "${placed[@]}" || return 2
      return 1
    fi
    placed+=("${triples[i]}" "${triples[i + 2]}")
  done
}

# Puts the rewrite <temp> at <target> and leaves in <backup> the very file it displaced. Renaming the rewrite over
# the target would drop a save made since the backup was copied from both files. So the target is renamed aside,
# the rewrite goes in only while the path is free, and the file set aside becomes the backup. A save that takes the
# path first stays, and the step fails. A hard kill between the two renames leaves the target set aside under the
# name report_compose_file_left_aside looks for.
put_compose_rewrite_in_place() {
  local target="$1" temp="$2" backup="$3" aside="${1}.restore-check.$$"
  mv "$target" "$aside" || return 1
  if place_compose_file_if_free "$temp" "$target"; then
    rm -f "$temp"
    mv -f "$aside" "$backup" || echo "⚠️  The file $target held before this update is $aside, not $backup."
    return 0
  fi
  if [[ -e "$target" ]]; then
    mv -f "$aside" "$backup"
    echo "❌ $target was saved while the update replaced it, so it stays as you saved it. The file from before that save is $backup."
  elif place_compose_file_if_free "$aside" "$target"; then
    rm -f "$aside"
  fi
  return 1
}

# Like replace_compose_files, and then restores every file if the project no longer renders or `check` (a function
# given the compose file) rejects the result. Arguments: <compose file> <check> then the triples. Returns 1 when it
# restored them, 2 when a restore failed, and 4 when a file was saved while it was checked: that file stays as saved,
# beside its backup.
replace_compose_files_validated() {
  local compose_file="$1"
  local check="$2"
  shift 2
  local triples=("$@")
  local i guarded=() rewrite_cksum

  # Taken from each rewrite before it goes in, so a restore can tell the file was not saved since.
  for ((i = 0; i < ${#triples[@]}; i += 3)); do
    rewrite_cksum="$(cksum <"${triples[i + 1]}")" || rewrite_cksum=""
    guarded+=("${triples[i]}" "${triples[i + 2]}" "$rewrite_cksum")
  done
  replace_compose_files "${triples[@]}" || return $?

  if ! render_compose_project "$compose_file" >/dev/null; then
    echo "❌ The updated Compose files are invalid."
  elif "$check" "$compose_file"; then
    return 0
  fi
  local restore_status=0
  restore_unedited_compose_files "${guarded[@]}" || restore_status=$?
  [[ $restore_status -ne 0 ]] && return "$restore_status"
  return 1
}

# Restores each <target> <backup> <checksum> triple whose target is still the file with that checksum (the rewrite
# this update put there). A target saved since is the operator's: it stays as saved, and its backup stays too.
# Returns 2 when a restore failed, 4 when a target was left as saved, 0 otherwise.
restore_unedited_compose_files() {
  local triples=("$@")
  local i edited=0 status
  for ((i = 0; i < ${#triples[@]}; i += 3)); do
    status=0
    restore_compose_file_if_unedited "${triples[i]}" "${triples[i + 1]}" "${triples[i + 2]}" || status=$?
    [[ $status -eq 2 ]] && return 2
    [[ $status -eq 4 ]] && edited=1
  done
  [[ $edited -eq 0 ]] || return 4
}

# Restores <target> from <backup> when <target> is still the file with <checksum>, without overwriting a save made
# while it does so. The target is renamed aside before its checksum is read, so a later save lands in a new file at
# the target's path, and the restored file is linked into place only while that path is free. Returns 0 when it
# restored the file, 2 when the restore failed, and 4 when the file was saved since and stays as saved.
# On a filesystem without hard links, a plain rename onto a still-free path takes the link's place.
restore_compose_file_if_unedited() {
  local target="$1" backup="$2" expected="$3"
  local aside="${target}.restore-check.$$" temp="${target}.restore.tmp"
  local saved="❌ $target changed while the update checked it, so the update left it as you saved it. The file from before the update is $backup."
  local failed="❌ Could not restore $target. Restore it from $backup by hand."
  if [[ -z "$expected" ]]; then
    echo "❌ The update could not tell whether $target changed while it checked it, so it left the file as it is. The file from before the update is $backup."
    return 4
  fi
  # Staged before the target is set aside, so the path is free only as long as a rename and a link take.
  rm -f "$temp"
  if ! cp -p "$backup" "$temp"; then
    rm -f "$temp"
    echo "$failed"
    return 2
  fi
  # Interrupted while the target is set aside (a hang-up included): put it back, unless a save has taken its place.
  local previous_traps args
  previous_traps="$(trap -p INT TERM HUP)"
  args="$(printf '%q ' "$target" "$aside" "$temp" "$backup")"
  # shellcheck disable=SC2064 # the paths are fixed now, on purpose
  trap "restore_interrupted_compose_file $args 130" INT
  # shellcheck disable=SC2064
  trap "restore_interrupted_compose_file $args 143" TERM
  # shellcheck disable=SC2064
  trap "restore_interrupted_compose_file $args 129" HUP
  local status=0
  restore_set_aside_compose_file "$target" "$backup" "$expected" "$aside" "$temp" "$saved" "$failed" || status=$?
  trap - INT TERM HUP
  [[ -n "$previous_traps" ]] && eval "$previous_traps"
  return "$status"
}

# A restore stopped by a hard kill (one no trap sees) while a <target> was set aside leaves it at
# <target>.restore-check.<pid> and nothing at <target>. Says so for each target given, and fails, rather than let
# Compose run without the file: a missing override would drop the operator's changes from the stack unnoticed.
report_compose_file_left_aside() {
  local target aside left=0
  for target in "$@"; do
    [[ -e "$target" ]] && continue
    for aside in "${target}".restore-check.*; do
      [[ -e "$aside" ]] || continue
      echo "❌ $target is missing: an earlier update was stopped while it had set the file aside as $aside."
      echo "Rename it back to $target, check it is the version you want, and rerun the update."
      left=1
      break
    done
  done
  return "$left"
}

# Puts <file> at <target> only while nothing else is there: a hard link, which fails on an existing target, or a
# rename onto a still-free path where the filesystem refuses hard links.
place_compose_file_if_free() {
  ln "$1" "$2" 2>/dev/null || { [[ ! -e "$2" ]] && mv "$1" "$2"; }
}

# The trap of restore_compose_file_if_unedited: puts the set-aside file back while its path is still free, says what
# it left when it could not, and exits with the signal's status. A stop that lands once a file is back in place (the
# backup, or the operator's save linked back) only cleans up: nothing is left to do.
restore_interrupted_compose_file() {
  local target="$1" aside="$2" temp="$3" backup="$4" code="$5"
  if [[ -e "$aside" && -e "$target" ]] &&
    { [[ "$aside" -ef "$target" || "$temp" -ef "$target" ]] || cmp -s "$target" "$backup"; }; then
    rm -f "$temp" "$aside"
    exit "$code"
  fi
  rm -f "$temp"
  if [[ -e "$aside" ]]; then
    if place_compose_file_if_free "$aside" "$target"; then
      rm -f "$aside"
    else
      echo "❌ The update stopped while it restored $target. The version it had set aside is $aside."
    fi
  fi
  exit "$code"
}

# The part of restore_compose_file_if_unedited that runs with the target set aside, under its trap.
restore_set_aside_compose_file() {
  local target="$1" backup="$2" expected="$3" aside="$4" temp="$5" saved="$6" failed="$7"
  if ! mv "$target" "$aside"; then
    rm -f "$temp"
    echo "$failed"
    return 2
  fi
  if [[ "$(cksum <"$aside" 2>/dev/null)" != "$expected" ]]; then
    rm -f "$temp"
    # The operator's save: back into place, unless a newer one has taken the path meanwhile.
    if place_compose_file_if_free "$aside" "$target"; then
      rm -f "$aside"
      echo "$saved"
    else
      echo "❌ $target was saved twice while the update checked it. It is your latest save; the one before it is $aside, and the file from before the update is $backup."
    fi
    return 4
  fi
  # Still the rewrite: the backup goes in, unless a save has taken the path since the rename.
  if place_compose_file_if_free "$temp" "$target"; then
    rm -f "$temp" "$aside"
    echo "   Restored $target from $backup."
    return 0
  fi
  rm -f "$temp"
  if [[ -e "$target" ]]; then
    rm -f "$aside"
    echo "$saved"
    return 4
  fi
  if place_compose_file_if_free "$aside" "$target"; then
    rm -f "$aside"
    echo "$failed"
  else
    echo "❌ Could not restore $target, or put back the version this update wrote, which is $aside. Restore $target from $backup by hand."
  fi
  return 2
}

# Restores each <target> <backup> pair, saying which it restored and which it could not. Fails if any could not be.
# Each backup is copied beside its target and renamed onto it, so a restore cut short leaves the target as it was,
# never half-written.
restore_compose_files() {
  local pairs=("$@")
  local i failed=0 temp
  for ((i = 0; i < ${#pairs[@]}; i += 2)); do
    temp="${pairs[i]}.restore.tmp"
    if cp -p "${pairs[i + 1]}" "$temp" && mv -f "$temp" "${pairs[i]}"; then
      echo "   Restored ${pairs[i]} from ${pairs[i + 1]}."
    else
      rm -f "$temp"
      echo "❌ Could not restore ${pairs[i]}. Restore it from ${pairs[i + 1]} by hand."
      failed=1
    fi
  done
  return "$failed"
}

migrate_legacy_valkey_image() {
  local compose_file="${1:-docker-compose.yml}"
  local backup_file="${compose_file}.before-valkey-8.1.9"
  local temp_file="${compose_file}.tmp"

  if [[ ! -f "$compose_file" ]]; then
    echo "❌ Cannot update Valkey because $compose_file does not exist."
    return 1
  fi

  if ! awk -v legacy_image="$legacy_valkey_image" '
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    /^services:[[:space:]]*$/ {
      in_services=1
      service_indent=-1
      next
    }
    in_services && /^[^[:space:]#]/ {
      in_services=0
      in_redis=0
    }
    in_services && /^[ ]+[A-Za-z0-9_-]+:[[:space:]]*$/ {
      line_indent=indentation($0)
      if (service_indent < 0) service_indent=line_indent
      if (line_indent == service_indent) in_redis=($0 ~ /^[ ]+redis:[[:space:]]*$/)
    }
    in_redis && /^[[:space:]]+image:[[:space:]]*/ && index($0, legacy_image) { found=1 }
    END { exit(found ? 0 : 1) }
  ' "$compose_file"; then
    return 0
  fi

  cp -p "$compose_file" "$temp_file"

  if ! awk -v legacy_image="$legacy_valkey_image" -v replacement_image="$multi_arch_valkey_image" '
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    /^services:[[:space:]]*$/ {
      in_services=1
      service_indent=-1
    }
    in_services && /^[^[:space:]#]/ && !/^services:[[:space:]]*$/ {
      in_services=0
      in_redis=0
    }
    in_services && /^[ ]+[A-Za-z0-9_-]+:[[:space:]]*$/ {
      line_indent=indentation($0)
      if (service_indent < 0) service_indent=line_indent
      if (line_indent == service_indent) in_redis=($0 ~ /^[ ]+redis:[[:space:]]*$/)
    }
    in_redis && /^[[:space:]]+image:[[:space:]]*/ && index($0, legacy_image) {
      sub(legacy_image, replacement_image)
      replacements++
    }
    { print }
    END { exit(replacements == 1 ? 0 : 1) }
  ' "$compose_file" >"$temp_file"; then
    rm -f "$temp_file"
    echo "❌ Could not update the bundled Valkey image. The original Compose file is unchanged."
    return 1
  fi

  if ! replace_compose_files_validated "$compose_file" true "$compose_file" "$temp_file" "$backup_file"; then
    return 1
  fi

  echo "✅ Updated bundled Valkey to the native amd64/arm64 image. Backup: $backup_file"
}

# Prints what the formbricks-migrate service starts in the project as Docker Compose renders it from whichever files
# it loads: a `service` line when the project has the service, then one `entrypoint<TAB>item` or `command<TAB>item`
# line per item of those two keys, each item as the JSON string holds it. `config <service>` renders the service's
# dependencies too, and a lifecycle hook has a `command` of its own, so the JSON is walked: only the two keys
# directly under `.services["formbricks-migrate"]` are read. Fails when the project does not render.
rendered_formbricks_migrate_start() {
  local rendered
  rendered=$(render_compose_project "$1" --format json formbricks-migrate) || return 1
  # Read as one record, so the walk keeps its place across lines.
  printf '%s' "$rendered" | awk '
    BEGIN { RS="\001" }
    {
      depth=0
      in_string=0
      for (i = 1; i <= length($0); i++) {
        c=substr($0, i, 1)
        if (in_string) {
          if (c == "\\") token=token c substr($0, ++i, 1)
          else if (c != "\"") token=token c
          else {
            in_string=0
            if (kind[depth] == "o" && want_key[depth]) {
              key[depth]=token
              want_key[depth]=0
            } else if (in_service && (depth == 3 || (depth == 4 && kind[4] == "a")) &&
              (key[3] == "entrypoint" || key[3] == "command")) print key[3] "\t" token
          }
        } else if (c == "\"") {
          in_string=1
          token=""
        } else if (c == "{" || c == "[") {
          depth++
          kind[depth]=(c == "{") ? "o" : "a"
          want_key[depth]=(c == "{")
          if (c == "{" && depth == 3 && !done && key[1] == "services" && key[2] == "formbricks-migrate") {
            in_service=1
            print "service"
          }
        } else if (c == "}" || c == "]") {
          if (in_service && depth == 3) {
            in_service=0
            done=1
          }
          depth--
        } else if (c == "," && kind[depth] == "o") want_key[depth]=1
      }
    }
  '
}

# Whether a service that starts what rendered_formbricks_migrate_start printed can start in the 6.4 image: Node, one
# of the image's own commands, or the image's CMD. formbricks-migrate takes no arguments, so it passes only alone.
# With `rewritten`, only the outcome of the rewrite below passes: the image's command as the whole entrypoint.
# Sets formbricks_migrate_program to the program the service starts.
formbricks_migrate_start_fits_image() {
  local start="$1" key item entrypoint=() command=()
  while IFS=$'\t' read -r key item; do
    case "$key" in
    entrypoint) entrypoint+=("$item") ;;
    command) command+=("$item") ;;
    esac
  done <<<"$start"
  # The first item of the entrypoint, or of the command when there is no entrypoint. Neither: the image's CMD.
  formbricks_migrate_program=""
  if [[ ${#entrypoint[@]} -gt 0 ]]; then
    formbricks_migrate_program="${entrypoint[0]}"
  elif [[ ${#command[@]} -gt 0 ]]; then
    formbricks_migrate_program="${command[0]}"
  fi
  if [[ "${2:-}" == rewritten ]]; then
    [[ ${#entrypoint[@]} -eq 1 && "$formbricks_migrate_program" == "formbricks-migrate" && ${#command[@]} -eq 0 ]]
    return
  fi
  [[ ${#entrypoint[@]} -gt 0 || ${#command[@]} -gt 0 ]] || return 0
  if [[ "$formbricks_migrate_program" =~ ^(/usr/local/bin/)?formbricks-migrate$ ]]; then
    [[ $((${#entrypoint[@]} + ${#command[@]})) -eq 1 ]]
    return
  fi
  [[ "$formbricks_migrate_program" =~ ^(/usr/local/bin/)?(node|formbricks-authzed|formbricks-authzed-prepare)$ ]]
}

# The check of the rewrite below: the rendered project has to run the service with the image's own command and
# nothing after it. An override file that still wraps the migration in a shell would otherwise only fail once the
# stack is down.
formbricks_migrate_runs_image_command() {
  local start formbricks_migrate_program
  if ! start=$(rendered_formbricks_migrate_start "$1") || ! formbricks_migrate_start_fits_image "$start" rewritten; then
    echo "❌ The Compose files Docker Compose loads would not run the formbricks-migrate service with the image's own command."
    return 1
  fi
}

# From 6.4 the app image has no shell (ENG-7336), so a formbricks-migrate service that still starts the migration
# through `sh -c`, as every Compose file up to 6.3 does, cannot start: the update would fail at the migration, with
# the stack already down. This gives the service the 6.4 shape: the image's `formbricks-migrate` command, which
# validates the environment and runs the migrations with the same 300 second limit.
#
# What the service starts is always read from the rendered project, never from one file: an override file, a merge
# key or COMPOSE_FILE can change it. The file is read only to tell whether it holds the stock service of 5.1 to
# 6.3, the one shape this step rewrites.
#
# Returns 0 when there was nothing to do (the service starts Node or one of the image's own commands, or the image
# this installation pins still has a shell: an older release, whose stock service is right for it) or it rewrote
# the service. Returns 1 when the operator has to change the service by hand before the update can go on, or the
# file was saved while this step rewrote it, 2 when a restore failed, and 4 when the file was saved while the
# rewrite was checked and stays as saved. Run after `docker compose pull`: it asks the pulled image whether it has
# the command.
migrate_formbricks_migrate_command() {
  local compose_file="${1:-docker-compose.yml}"
  local backup_file="${compose_file}.before-migrate-command"
  local temp_file="${compose_file}.tmp"

  if [[ ! -f "$compose_file" ]]; then
    echo "❌ Cannot update the formbricks-migrate service because $compose_file does not exist."
    return 1
  fi

  local start formbricks_migrate_program
  if ! start=$(rendered_formbricks_migrate_start "$compose_file" 2>/dev/null); then
    # Compose refuses to render a service the project does not have. Such a project has no migration command to
    # judge; the update fails on that as it did before.
    local services
    if services=$(render_compose_project "$compose_file" --services) && ! grep -qx 'formbricks-migrate' <<<"$services"; then
      return 0
    fi
    echo "❌ Could not read the formbricks-migrate service from the Compose project. $compose_file is unchanged."
    return 1
  fi
  # The usual case from the second 6.4 update on, and for every new installation.
  formbricks_migrate_start_fits_image "$start" && return 0

  # An installation pinned to a release before 6.4 keeps its shell, and its service as it is. Node is in every
  # release's image, so it can say whether the command is.
  local probe_status=0
  sudo docker compose run --rm --no-deps --entrypoint node formbricks-migrate \
    -e 'process.exit(require("node:fs").existsSync("/usr/local/bin/formbricks-migrate") ? 0 : 3)' || probe_status=$?
  [[ $probe_status -eq 3 ]] && return 0
  if [[ $probe_status -ne 0 ]]; then
    echo "❌ Could not check whether the Formbricks image still has a shell, which the formbricks-migrate service may need. $compose_file is unchanged."
    return 1
  fi

  # Reads the file twice: the first pass decides, the second writes. Exits 0 when it rewrote the service, 4 when
  # the file does not hold exactly one formbricks-migrate service in the stock shape, and 1 when the rewrite did
  # not come out whole.
  local rewrite_program='
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    function spaces(count,    padding) {
      padding=""
      while (count-- > 0) padding=padding " "
      return padding
    }
    # Drops the line ending and the whitespace around the rest.
    function content(text) {
      sub(/\r$/, "", text)
      sub(/^[[:space:]]+/, "", text)
      sub(/[[:space:]]+$/, "", text)
      return text
    }
    # Sets kind to "service" (a service header), "child" (a direct key of formbricks-migrate), "nested" (a line
    # below one of its keys) or "".
    function classify(line,    line_indent) {
      kind=""
      if (line ~ /^services:[[:space:]]*(#.*)?\r?$/) {
        in_services=1
        in_migrate=0
        service_indent=-1
        return
      }
      if (!in_services) return
      if (line ~ /^[^[:space:]#]/) {
        in_services=0
        in_migrate=0
        return
      }
      if (line !~ /^[ ]*[^[:space:]#]/) return
      line_indent=indentation(line)
      if (service_indent < 0) service_indent=line_indent
      if (line_indent <= service_indent) {
        in_migrate=(line ~ /^[ ]+["\047]?formbricks-migrate["\047]?:[[:space:]]*(&[^[:space:]]+)?[[:space:]]*(#.*)?\r?$/)
        child_indent=-1
        key=""
        kind="service"
        return
      }
      if (!in_migrate) return
      if (child_indent < 0) child_indent=line_indent
      if (line_indent <= child_indent) {
        key=line
        sub(/^[ ]+/, "", key)
        sub(/[[:space:]]*:.*$/, "", key)
        gsub(/["\047]/, "", key)
        kind="child"
        return
      }
      kind="nested"
    }
    # Whether the file holds the stock service: `entrypoint: ["sh", "-c"]` and the stock command as the one string
    # of a flow sequence, `[ "<command>", ]`.
    function stock(    command) {
      command=command_text
      if (command ~ /^\[.*\]$/) {
        command=content(substr(command, 2, length(command) - 2))
        sub(/,$/, "", command)
        if (command ~ /^".*"$/ || command ~ /^\047.*\047$/) command=substr(command, 2, length(command) - 2)
      }
      return migrate_services == 1 && entrypoints == 1 && commands == 1 &&
        entrypoint_text ~ /^\[[[:space:]]*["\047]?sh["\047]?,[[:space:]]*["\047]?-c["\047]?[[:space:]]*\]$/ &&
        (command == stock_command || command == stock_command_5_1)
    }
    FNR == 1 {
      pass++
      in_services=0
      in_migrate=0
      if (pass == 2 && !stock()) {
        status=4
        exit status
      }
    }
    pass == 1 {
      classify($0)
      if (kind == "service" && in_migrate) migrate_services++
      if (kind == "child" && key == "entrypoint") entrypoints++
      if (kind == "child" && key == "command") commands++
      if ((kind == "child" || kind == "nested") && (key == "entrypoint" || key == "command")) {
        text=$0
        if (kind == "child") sub(/^[ ]+["\047]?[a-z]+["\047]?[[:space:]]*:/, "", text)
        text=content(text)
        if (text == "") next
        if (key == "entrypoint") entrypoint_text=entrypoint_text (entrypoint_text == "" ? "" : " ") text
        else command_text=command_text (command_text == "" ? "" : " ") text
      }
      next
    }
    {
      classify($0)
      eol=($0 ~ /\r$/) ? "\r" : ""
      if (kind == "child" && key == "entrypoint") {
        print spaces(child_indent) "# The image has no shell. Its own command validates the environment, then runs the migrations with a" eol
        print spaces(child_indent) "# 300 second limit." eol
        print spaces(child_indent) "entrypoint: [\"formbricks-migrate\"]" eol
        entrypoints_written++
        next
      }
      if ((kind == "child" || kind == "nested") && key == "command") {
        if (kind == "child") commands_removed++
        next
      }
      print
    }
    END {
      if (status) exit status
      exit (pass == 2 && entrypoints_written == 1 && commands_removed == 1) ? 0 : 1
    }
  '
  # The command the service ran from 5.2 to 6.3, and the one of 5.1, which had no environment check yet.
  local stock_migration='if command -v timeout >/dev/null 2>&1; then timeout 300 node packages/database/dist/scripts/apply-migrations.js; else node packages/database/dist/scripts/apply-migrations.js; fi'
  local rewrite=(awk -v "stock_command=node /home/nextjs/validate-env.mjs && $stock_migration"
    -v "stock_command_5_1=$stock_migration" "$rewrite_program")

  local by_hand="Give it 'entrypoint: [\"formbricks-migrate\"]' and no command, or see $migrate_command_upgrade_note_url"
  local status=0
  "${rewrite[@]}" "$compose_file" "$compose_file" >/dev/null || status=$?
  # With COMPOSE_FILE set in .env, or a compose.yaml that Compose prefers beside it, the service may come from
  # files this step has not read, so it rewrites none.
  if [[ $status -ne 0 ]] || env_sets_compose_file "$compose_file" || ! compose_loads_file "$compose_file"; then
    echo "❌ As Docker Compose loads it, the formbricks-migrate service starts '$formbricks_migrate_program', and the Formbricks image now holds only Node and its own commands, no shell. The migration could not start, so the update changed nothing. $by_hand"
    return 1
  fi

  # Rewritten from a snapshot, so the file put in place is the rewrite of exactly what the snapshot holds. Both are
  # `cp -p` copies, so the result keeps the original's mode: a one-click file holds the app's secrets, and so does
  # the snapshot, which every path below removes.
  local snapshot="${backup_file}.snapshot"
  local changed_meanwhile="❌ $compose_file changed while this update rewrote its formbricks-migrate service, so the update left the file as you saved it."
  if cp -p "$compose_file" "$snapshot" && cp -p "$snapshot" "$temp_file"; then
    "${rewrite[@]}" "$snapshot" "$snapshot" >"$temp_file" || status=$?
  else
    status=1
  fi
  if [[ $status -ne 0 ]]; then
    rm -f "$snapshot" "$temp_file"
    echo "❌ Could not update the formbricks-migrate service. $compose_file is unchanged. $by_hand"
    return 1
  fi
  if ! cmp -s "$snapshot" "$compose_file"; then
    rm -f "$snapshot" "$temp_file"
    echo "$changed_meanwhile"
    return 1
  fi
  local rewrite_cksum
  rewrite_cksum="$(cksum <"$temp_file")" || rewrite_cksum=""

  local replace_status=0
  replace_compose_files_validated "$compose_file" formbricks_migrate_runs_image_command \
    "$compose_file" "$temp_file" "$backup_file" || replace_status=$?
  if [[ $replace_status -ne 0 ]]; then
    rm -f "$snapshot"
    [[ $replace_status -eq 1 ]] && echo "   $compose_file is as it was. $by_hand"
    return "$replace_status"
  fi
  # The backup is the very file the rewrite displaced. A save made since the snapshot is in it and not in the
  # rewrite, so it goes back, unless the file was saved again since.
  if ! cmp -s "$snapshot" "$backup_file"; then
    rm -f "$snapshot"
    echo "$changed_meanwhile"
    local restore_status=0
    restore_unedited_compose_files "$compose_file" "$backup_file" "$rewrite_cksum" || restore_status=$?
    [[ $restore_status -eq 2 ]] && return 2
    return 1
  fi
  rm -f "$snapshot"

  echo "✅ The formbricks-migrate service now runs the image's own migration command: the image has no shell from 6.4."
  echo "   Backup: $backup_file"
}

# Accepts the project only when the authzed-ops service renders with its profile on, and binds the database and the
# keys the app's migrations read to the same values as the formbricks service. A plain `config` leaves a service of an
# inactive profile half-loaded (it never reads its env_file, say), so it would not catch a broken one. An override file
# can set a key on one service only, and preparation would then copy two-factor setups under another key than the app
# reads them with. The rendered project holds the secrets, so it is compared here and never printed.
authzed_ops_matches_app_bindings() {
  local compose_dir rendered
  compose_dir="$(dirname "$1")"
  rendered="$(cd "$compose_dir" && sudo docker compose --profile authzed-ops config formbricks authzed-ops)" || return 1

  # Compose renders each service's environment as a mapping at a fixed depth; a long or multi-line value continues on
  # deeper lines, which are compared with it. A key both services leave out matches.
  if ! printf '%s\n' "$rendered" | awk '
    BEGIN { split("DATABASE_URL ENCRYPTION_KEY BETTER_AUTH_SECRET NEXTAUTH_SECRET", names, " ") }
    /^services:[[:space:]]*$/ { in_services=1; next }
    /^[^[:space:]]/ { in_services=0; service=""; next }
    !in_services { next }
    /^  [^ ]/ {
      service=$0
      sub(/^  /, "", service)
      sub(/:.*/, "", service)
      if (service != "formbricks" && service != "authzed-ops") service=""
      if (service != "") seen[service]=1
      in_env=0
      key=""
      next
    }
    service == "" { next }
    /^    [^ ]/ { in_env=($0 ~ /^    environment:[[:space:]]*$/); key=""; next }
    !in_env { next }
    /^      [^ ]/ {
      key=$0
      sub(/^      /, "", key)
      sub(/:.*/, "", key)
      value[service, key]=$0
      next
    }
    key != "" { value[service, key]=value[service, key] "\n" $0 }
    END {
      if (!seen["formbricks"] || !seen["authzed-ops"]) exit 1
      for (i in names) if (value["formbricks", names[i]] != value["authzed-ops", names[i]]) exit 1
    }
  '; then
    echo "❌ The authzed-ops service would not get the formbricks service's DATABASE_URL, ENCRYPTION_KEY, BETTER_AUTH_SECRET and NEXTAUTH_SECRET: a Compose override likely sets one on a single service."
    return 1
  fi
}

# Gives the authzed-ops service of a Compose file from before 6.3 the app's environment and .env, as the
# docker-compose.yml of 6.3 does (ENG-1825). Upgrade preparation runs in that service, and from 6.3 it runs the
# app's migrations, which read ENCRYPTION_KEY and the auth secret; before, the service merged only the database URL
# and set a placeholder key. Only that exact shape is rewritten, and only in authzed-ops: authzed-initialize keeps
# its own. A file already in the 6.3 shape is left alone, and so is a service changed beyond recognition (an anchor
# on it included: another service could extend it), with a warning. Returns 0 then too, 1 when the rewrite failed
# and the file is unchanged, 2 when a restore failed, 3 when the operator has to act before the update can go on
# (an interrupted run left a file to reconcile, or the file was saved while this run rewrote it). Sets
# authzed_ops_rewrite_backup when this call rewrote it, and authzed_ops_rewrite_cksum to the checksum of the rewrite
# it staged, so a later restore can tell the file was not edited since. With COMPOSE_FILE set in .env, or a
# compose.yaml that Compose prefers beside it, Compose may not load this file at all, so the step leaves it alone,
# with a warning, as the port and IPv6 steps do.
#
# The backup keeps an `.unchecked` name until the rewritten file has passed its checks. A run stopped between
# putting the rewrite in place and checking it leaves that name behind, and the next run restores it first, so a
# file in the 6.3 shape is only ever accepted unchecked when this step did not write it. It restores it only over
# the file that run wrote: a file changed since is left alone, and the update stops with it unchanged (3).
migrate_authzed_ops_environment() {
  local compose_file="${1:-docker-compose.yml}"
  local backup_file="${compose_file}.before-authzed-ops-environment"
  local unchecked_backup="${backup_file}.unchecked"
  local temp_file="${compose_file}.tmp"
  authzed_ops_rewrite_backup=""
  authzed_ops_rewrite_cksum=""

  if [[ ! -f "$compose_file" ]]; then
    echo "❌ Cannot update the authzed-ops service because $compose_file does not exist."
    return 1
  fi

  # Reads the file twice: the first pass decides, the second writes. Exits 0 when it rewrote the service, 3 when it
  # is already in the 6.3 shape, 4 when it is in neither shape, and 1 when the rewrite did not come out whole.
  local rewrite_program='
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    function spaces(count,    padding) {
      padding=""
      while (count-- > 0) padding=padding " "
      return padding
    }
    # Sets kind to what the line is: "service" (a service header), "ops-child" (a direct key of authzed-ops),
    # "env-entry" (a direct entry of its environment mapping), "env-comment" (a comment in that mapping) or "".
    function classify(line,    line_indent) {
      kind=""
      if (line ~ /^services:[[:space:]]*(#.*)?\r?$/) {
        in_services=1
        in_ops=0
        in_env=0
        service_indent=-1
        return
      }
      if (!in_services) return
      if (line ~ /^[^[:space:]#]/) {
        in_services=0
        in_ops=0
        in_env=0
        return
      }
      if (line ~ /^[ ]*#/) {
        if (in_env) kind="env-comment"
        return
      }
      if (line !~ /^[ ]*[^[:space:]]/) return
      line_indent=indentation(line)
      if (service_indent < 0) service_indent=line_indent
      if (line_indent <= service_indent) {
        in_ops=(line ~ /^[ ]+["\047]?authzed-ops["\047]?:[[:space:]]*(&[^[:space:]]+)?[[:space:]]*(#.*)?\r?$/)
        in_env=0
        child_indent=-1
        env_indent=-1
        kind="service"
        return
      }
      if (!in_ops) return
      if (child_indent < 0) child_indent=line_indent
      if (line_indent <= child_indent) {
        in_env=(line_indent == child_indent && line ~ /^[ ]+environment:[[:space:]]*(#.*)?\r?$/)
        env_indent=-1
        kind="ops-child"
        return
      }
      if (!in_env) return
      if (env_indent < 0) env_indent=line_indent
      if (line_indent == env_indent) kind="env-entry"
    }
    function is_old_comment(line) {
      sub(/^[ ]*/, "", line)
      sub(/[[:space:]]*$/, "", line)
      return line == "# Backfill is the only operation that reads Formbricks PostgreSQL. The other required values are" ||
        line == "# inert placeholders for the shared server environment validator and are not application secrets."
    }
    function decide() {
      if (ops_services != 1) return 4
      if (new_merge == 1 && !old_merge && !placeholder) return 3
      # The stock 6.2 service has no env_file: one the operator added may not be the app\047s .env.
      if (old_merge == 1 && placeholder == 1 && !new_merge && !other_merge && !other_key && !list_entries &&
        !ops_anchor && !has_env_file && env_blocks == 1 && anchor_line && anchor_line < ops_line) return 0
      return 4
    }
    FNR == 1 {
      pass++
      in_services=0
      in_ops=0
      in_env=0
      if (pass == 2) {
        status=decide()
        if (status) exit status
      }
    }
    pass == 1 {
      classify($0)
      if (!anchor_line && $0 ~ /&app-environment([[:space:]]|\r?$)/) anchor_line=FNR
      if (kind == "service" && in_ops) {
        ops_services++
        ops_line=FNR
        if ($0 ~ /&[^[:space:]]+/) ops_anchor++
      }
      if (kind == "ops-child" && $0 ~ /^[ ]+env_file:/) has_env_file=1
      if (kind == "ops-child" && in_env) env_blocks++
      if (kind == "env-entry") {
        if (!entry_step) entry_step=env_indent - child_indent
        if ($0 ~ /^[ ]+<<:[[:space:]]*\*formbricks-database[[:space:]]*(#.*)?\r?$/) old_merge++
        else if ($0 ~ /^[ ]+<<:[[:space:]]*\*app-environment[[:space:]]*(#.*)?\r?$/) new_merge++
        else if ($0 ~ /^[ ]+<<:/) other_merge++
        if ($0 ~ /^[ ]+ENCRYPTION_KEY:[[:space:]]*("authzed-ops-unused"|\047authzed-ops-unused\047|authzed-ops-unused)[[:space:]]*(#.*)?\r?$/) placeholder++
        else if ($0 ~ /^[ ]+["\047]?ENCRYPTION_KEY["\047]?[[:space:]]*:/) other_key++
        if ($0 ~ /^[ ]*-/) list_entries++
      }
      next
    }
    {
      classify($0)
      eol=($0 ~ /\r$/) ? "\r" : ""
      if (kind == "ops-child" && in_env) {
        print spaces(child_indent) "# Upgrade preparation (`--entrypoint formbricks-authzed-prepare`) runs the app\047s database migrations, and" eol
        print spaces(child_indent) "# the 6.3 copy of legacy two-factor setups reads ENCRYPTION_KEY and the auth secret. This service therefore" eol
        print spaces(child_indent) "# takes the app\047s own environment and .env; only the values below override it." eol
        print spaces(child_indent) "env_file:" eol
        print spaces(child_indent + entry_step) "- path: .env" eol
        print spaces(child_indent + entry_step + 2) "required: false" eol
        env_file_added++
      }
      if (kind == "env-comment" && is_old_comment($0)) {
        dropped_comments++
        next
      }
      if (kind == "env-entry" && $0 ~ /^[ ]+ENCRYPTION_KEY:/) {
        removed_keys++
        next
      }
      if (kind == "env-entry" && $0 ~ /^[ ]+<<:/) {
        sub(/\*formbricks-database/, "*app-environment")
        merges++
        print
        if (dropped_comments) {
          print spaces(env_indent) "# Inert placeholders for the shared server environment validator: no operation here calls these." eol
        }
        next
      }
      print
    }
    END {
      if (pass < 2) exit 4
      if (status) exit status
      exit (merges == 1 && removed_keys == 1 && env_file_added == 1) ? 0 : 1
    }
  '

  # A run killed before it removed its snapshot leaves one behind, holding the app's secrets: nothing reads it.
  rm -f "${unchecked_backup}.snapshot"
  if [[ -e "$unchecked_backup" && ! -f "$unchecked_backup" ]]; then
    echo "❌ Could not update the authzed-ops service: $unchecked_backup is in the way and isn't a file. $compose_file is unchanged."
    return 1
  fi
  if [[ -f "$unchecked_backup" ]]; then
    # Puts back only what that run wrote. A file changed since (by hand, say) is the operator's to reconcile.
    local rewritten_status=0
    if ! cp -p "$unchecked_backup" "$temp_file"; then
      rm -f "$temp_file"
      echo "❌ An earlier update stopped before it checked the authzed-ops service it rewrote, and this run could not compare $compose_file with $unchecked_backup. Keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
      return 3
    fi
    awk "$rewrite_program" "$unchecked_backup" "$unchecked_backup" >"$temp_file" || rewritten_status=$?
    if cmp -s "$unchecked_backup" "$compose_file"; then
      # Stopped before the rewrite was put in place: the file is still the one before it.
      rm -f "$temp_file" "$unchecked_backup"
    elif [[ $rewritten_status -eq 0 ]] && cmp -s "$temp_file" "$compose_file"; then
      local interrupted_cksum interrupted_status=0
      interrupted_cksum="$(cksum <"$temp_file")" || interrupted_cksum=""
      rm -f "$temp_file"
      echo "⚠️ An earlier update stopped before it checked the authzed-ops service it rewrote. Starting again from the file before it."
      restore_compose_file_if_unedited "$compose_file" "$unchecked_backup" "$interrupted_cksum" || interrupted_status=$?
      [[ $interrupted_status -eq 2 ]] && return 2
      if [[ $interrupted_status -eq 4 ]]; then
        echo "   Keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
        return 3
      fi
      rm -f "$unchecked_backup"
    else
      rm -f "$temp_file"
      echo "❌ An earlier update stopped before it checked the authzed-ops service it rewrote, and $compose_file has changed since. Compare it with $unchecked_backup, keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
      return 3
    fi
  fi

  # The project the checks render may not hold this file.
  if env_sets_compose_file "$compose_file"; then
    echo "⚠️ .env sets COMPOSE_FILE, so the update cannot tell which file holds the authzed-ops service and left $compose_file as it was. Upgrade preparation there needs the app's ENCRYPTION_KEY and auth secret: see the 6.3 upgrade notes, $authzed_ops_upgrade_note_url"
    return 0
  fi
  if ! compose_loads_file "$compose_file"; then
    echo "⚠️ Docker Compose loads another file in $(dirname "$compose_file") (a compose.yaml, say) instead of $compose_file, so the update left $compose_file as it was. Upgrade preparation there needs the app's ENCRYPTION_KEY and auth secret: see the 6.3 upgrade notes, $authzed_ops_upgrade_note_url"
    return 0
  fi

  # Rewritten from a snapshot, so the file put in place is the rewrite of exactly what is backed up. Both are `cp -p`
  # copies, so the result keeps the original's mode: a one-click file holds the app's secrets.
  local snapshot="${unchecked_backup}.snapshot"
  if ! cp -p "$compose_file" "$snapshot" || ! cp -p "$snapshot" "$temp_file"; then
    rm -f "$snapshot" "$temp_file"
    echo "❌ Could not update the authzed-ops service. $compose_file is unchanged."
    return 1
  fi
  local status=0
  awk "$rewrite_program" "$snapshot" "$snapshot" >"$temp_file" || status=$?
  if [[ $status -ne 0 ]]; then
    rm -f "$snapshot" "$temp_file"
  fi
  case "$status" in
    0) ;;
    3) return 0 ;;
    4)
      echo "⚠️ The authzed-ops service in $compose_file is customized, so the update left it as it was. Upgrade preparation there needs the app's ENCRYPTION_KEY and auth secret: see the 6.3 upgrade notes, $authzed_ops_upgrade_note_url"
      return 0
      ;;
    *)
      echo "❌ Could not update the authzed-ops service. $compose_file is unchanged."
      return 1
      ;;
  esac

  local edited_during_rewrite="❌ $compose_file changed while this update rewrote its authzed-ops service, so the update left the file as you saved it."
  if ! cmp -s "$snapshot" "$compose_file"; then
    rm -f "$snapshot" "$temp_file"
    echo "$edited_during_rewrite"
    return 3
  fi
  # The rewrite as staged, before it goes in: an edit saved during the checks below is then never taken for it.
  local rewrite_cksum
  if ! rewrite_cksum="$(cksum <"$temp_file")"; then
    rm -f "$snapshot" "$temp_file"
    echo "❌ Could not update the authzed-ops service. $compose_file is unchanged."
    return 1
  fi
  local replace_status=0
  replace_compose_files_validated "$compose_file" authzed_ops_matches_app_bindings \
    "$compose_file" "$temp_file" "$unchecked_backup" || replace_status=$?
  if [[ $replace_status -ne 0 ]]; then
    rm -f "$snapshot"
    # Restored already, unless the restore failed (2): then the backup is what the operator restores by hand. A file
    # saved during the checks (4) stays as saved, and the `.unchecked` backup beside it is what the next run compares.
    [[ $replace_status -eq 1 ]] && rm -f "$unchecked_backup"
    if [[ $replace_status -eq 4 ]]; then
      echo "   Keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
      return 3
    fi
    return "$replace_status"
  fi
  # The backup is the file as it was just before the rewrite went in: an edit saved since the snapshot is in it, and
  # not in the rewrite, so it goes back, unless the file was saved again during the checks.
  local restore_status=0
  if ! cmp -s "$snapshot" "$unchecked_backup"; then
    rm -f "$snapshot"
    echo "$edited_during_rewrite"
    restore_unedited_compose_files "$compose_file" "$unchecked_backup" "$rewrite_cksum" || restore_status=$?
    [[ $restore_status -eq 2 ]] && return 2
    if [[ $restore_status -eq 4 ]]; then
      echo "   Keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
      return 3
    fi
    rm -f "$unchecked_backup"
    return 3
  fi
  rm -f "$snapshot"
  # A directory at the backup's path would take the file inside it, and the rollback would find no file there.
  if [[ -d "$backup_file" ]] || ! mv -f "$unchecked_backup" "$backup_file"; then
    echo "❌ Could not keep the backup of $compose_file as $backup_file (a directory there, or the move failed). Restoring it."
    restore_unedited_compose_files "$compose_file" "$unchecked_backup" "$rewrite_cksum" || restore_status=$?
    [[ $restore_status -eq 2 ]] && return 2
    if [[ $restore_status -eq 4 ]]; then
      echo "   Keep the version you want as $compose_file, delete $unchecked_backup, then run the update again."
      return 3
    fi
    rm -f "$unchecked_backup"
    return 1
  fi
  authzed_ops_rewrite_backup="$backup_file"
  authzed_ops_rewrite_cksum="$rewrite_cksum"

  echo "✅ The authzed-ops service now takes the app's environment and .env, so upgrade preparation can run there."
  echo "   Backup: $backup_file"
}

# Writes <file> to <output> with the formbricks service's bare published `3000:3000` bound to `127.0.0.1`.
# Returns 0 when it rewrote one, 3 when there was nothing to rewrite, anything else on failure (<output> removed).
# Only the bare mapping is rewritten, keeping a trailing comment; a host IP or port the operator chose is theirs.
rewrite_formbricks_port_to_loopback() {
  local file="$1"
  local output="$2"

  local rewrite_program='
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    /^services:[[:space:]]*(#.*)?$/ {
      in_services=1
      in_formbricks=0
      in_ports=0
      service_indent=-1
      print
      next
    }
    in_services && /^[^[:space:]#]/ {
      in_services=0
      in_formbricks=0
      in_ports=0
    }
    # Any content line at the services level starts a service, so a header in an unusual form (a tag, a dotted
    # anchor) still ends the one before it. Only the direct children of formbricks can be its ports: key, which
    # keeps a nested deploy: ports: or the text of a block scalar out of it.
    in_services && /^[ ]*[^[:space:]#]/ {
      line_indent=indentation($0)
      if (service_indent < 0) service_indent=line_indent
      if (line_indent <= service_indent) {
        in_formbricks=($0 ~ /^[ ]+["\047]?formbricks["\047]?:[[:space:]]*(&[^[:space:]]+)?[[:space:]]*(#.*)?\r?$/)
        child_indent=-1
        in_ports=0
      } else if (in_formbricks && child_indent < 0) {
        child_indent=line_indent
      }
    }
    in_formbricks && indentation($0) == child_indent && /^[ ]+ports:[[:space:]]*(#.*)?\r?$/ {
      in_ports=1
      ports_indent=indentation($0)
      print
      next
    }
    in_ports && /^[ ]*[^[:space:]#]/ && indentation($0) <= ports_indent && $0 !~ /^[ ]*-/ { in_ports=0 }
    in_ports && /^[ ]*-[[:space:]]*/ {
      match($0, /^[ ]*-[[:space:]]*/)
      prefix=substr($0, 1, RLENGTH)
      value=substr($0, RLENGTH + 1)
      # Keep a CRLF line ending on the rewritten line.
      eol=(value ~ /\r$/) ? "\r" : ""
      sub(/[[:space:]]+$/, "", value)
      # Split off a trailing YAML comment: after the closing quote, or after whitespace in a plain scalar.
      rest=""
      quote=""
      first=substr(value, 1, 1)
      if (first == "\"" || first == "\047") {
        close_at=index(substr(value, 2), first)
        if (close_at > 0) {
          quote=first
          rest=substr(value, close_at + 2)
          value=substr(value, 2, close_at - 1)
        }
      } else if (match(value, /[[:space:]]+#/)) {
        rest=substr(value, RSTART)
        value=substr(value, 1, RSTART - 1)
      }
      if (rest ~ /^([[:space:]]+#.*)?$/ && (value == "3000:3000" || value == "3000:3000/tcp")) {
        suffix=(value == "3000:3000/tcp") ? "/tcp" : ""
        # Compose recommends quoting port mappings; an unquoted one gets double quotes.
        if (quote == "") quote="\""
        print prefix quote "127.0.0.1:3000:3000" suffix quote rest eol
        replacements++
        next
      }
    }
    { print }
    END { exit(replacements > 0 ? 0 : 3) }
  '

  # Written into a `cp -p` copy so the result keeps the original's mode: the file holds secrets. If that copy
  # fails, awk would create the output with the default umask, so stop before writing anything.
  if ! cp -p "$file" "$output"; then
    rm -f "$output"
    return 1
  fi
  local status=0
  awk "$rewrite_program" "$file" >"$output" || status=$?
  if [[ $status -ne 0 ]]; then
    rm -f "$output"
  fi
  return "$status"
}

# Accepts the rendered project only when the formbricks service publishes host port 3000 exactly once, on
# 127.0.0.1: the outcome the narrowing is for. Anything else means it did not take effect in the files Compose
# actually loads (say, a compose.yaml it prefers over docker-compose.yml), or that two bindings would collide,
# which the update would only find out after stopping the stack. The rare pairs that could coexist (TCP and
# UDP, two addresses) are rejected too, which only means the port stays as it was.
formbricks_port_on_loopback_only() {
  local rendered
  rendered=$(render_compose_project "$1" --format json formbricks) || return 1
  # Each port is a flat JSON object, so with whitespace dropped (whatever Compose's formatting), an innermost
  # {...} holding "published":"3000" is one binding of host port 3000.
  local bindings
  bindings=$(printf '%s' "$rendered" | tr -d '[:space:]' | grep -oE '\{[^{}]*\}' |
    grep -E '"published":"?3000"?[,}]' || true)
  local count loopback
  count=$(printf '%s' "$bindings" | grep -c . || true)
  loopback=$(printf '%s' "$bindings" | grep -c '"host_ip":"127\.0\.0\.1"' || true)
  if [[ "$count" -gt 1 ]]; then
    echo "❌ The formbricks service would publish port 3000 more than once."
    return 1
  fi
  if [[ "$count" -ne 1 || "$loopback" -ne 1 ]]; then
    echo "❌ The Compose files Docker Compose loads would not publish port 3000 on 127.0.0.1 only."
    return 1
  fi
}

# Narrows the formbricks service's published port from `3000:3000` (every interface) to `127.0.0.1:3000:3000`
# (ENG-3983). In the one-click setup Traefik reaches the app over the Compose network, so the published port is
# only ever needed on the host itself; on any other interface it is a way around Traefik and everything it
# enforces (TLS, request limits, the forwarding headers the app trusts). Docker-published ports also skip UFW.
# An override file beside it is narrowed too, so the merged project does not publish the port twice. With
# "validate" (the update path) every changed file is backed up, and all are restored if the merged project does
# not render or would not publish the port on 127.0.0.1 only. Returns 2 when a restore failed and the files are unsafe,
# and 4 when a file was saved during the checks and stays as saved.
bind_formbricks_port_to_loopback() {
  local compose_file="${1:-docker-compose.yml}"
  local mode="${2:-}"

  if [[ ! -f "$compose_file" ]]; then
    echo "❌ Cannot narrow the Formbricks port because $compose_file does not exist."
    return 1
  fi

  # The files to narrow are unknown when .env picks them.
  if [[ "$mode" == "validate" ]] && env_sets_compose_file "$compose_file"; then
    echo "⚠️ .env sets COMPOSE_FILE, so the update cannot tell which files Docker Compose loads."
    return 1
  fi

  local files=("$compose_file")
  local override_file
  override_file="$(compose_override_file "$compose_file")"
  if [[ -n "$override_file" ]]; then
    files+=("$override_file")
  fi

  local file status i triples=() rewritten=()
  for file in "${files[@]}"; do
    status=0
    rewrite_formbricks_port_to_loopback "$file" "${file}.tmp" || status=$?
    if [[ $status -eq 0 ]]; then
      triples+=("$file" "${file}.tmp" "${file}.before-loopback-port")
      rewritten+=("$file")
    elif [[ $status -ne 3 ]]; then
      echo "❌ Could not narrow the Formbricks port in $file. Nothing was changed."
      for ((i = 0; i < ${#triples[@]}; i += 3)); do rm -f "${triples[i + 1]}"; done
      return 1
    fi
  done
  if [[ ${#triples[@]} -eq 0 ]]; then
    return 0
  fi

  if [[ "$mode" != "validate" ]]; then
    # The installer has just written docker-compose.yml, so it needs no backup; an override kept from an earlier
    # install is the operator's and does.
    if [[ "${rewritten[*]}" == "$compose_file" ]]; then
      if ! mv "${triples[1]}" "${triples[0]}"; then
        rm -f "${triples[1]}"
        echo "❌ Could not write ${triples[0]}. It is unchanged."
        return 1
      fi
      return 0
    fi
    replace_compose_files "${triples[@]}" || return $?
    echo "🔒 Published port 3000 on 127.0.0.1 only in ${rewritten[*]} (each kept as <file>.before-loopback-port)."
    return 0
  fi

  replace_compose_files_validated "$compose_file" formbricks_port_on_loopback_only "${triples[@]}" || return $?

  echo "🔒 From this update on, Formbricks publishes port 3000 on 127.0.0.1 only. Traefik still serves it on 80/443."
  echo "   Changed: ${rewritten[*]} (each kept as <file>.before-loopback-port). To reach port 3000 from"
  echo "   other machines on purpose, publish it on an explicit address instead, such as - 0.0.0.0:3000:3000."
}

# Whether this Docker Engine keeps a port published on 127.0.0.1 off the local network. Before 28.0, hosts on the
# same L2 segment could reach it (moby/moby#45610); 28.2.0 to 28.3.2 lost that protection on a firewalld reload
# (CVE-2025-54388). An unknown version is given the benefit of the doubt.
docker_engine_isolates_loopback_ports() {
  local version="${1%%[-+]*}"
  local major minor patch
  IFS=. read -r major minor patch <<<"$version"
  [[ "$major" =~ ^[0-9]+$ && "${minor:-0}" =~ ^[0-9]+$ && "${patch:-0}" =~ ^[0-9]+$ ]] || return 0
  local numeric=$((major * 10000 + ${minor:-0} * 100 + ${patch:-0}))
  ((numeric >= 280000)) || return 1
  ((numeric < 280200 || numeric >= 280303))
}

# Arguments: the docker command to ask (default: sudo docker).
warn_if_docker_exposes_loopback_ports() {
  local docker_command=("$@")
  if [[ ${#docker_command[@]} -eq 0 ]]; then
    docker_command=(sudo docker)
  fi
  local version
  version=$("${docker_command[@]}" version --format '{{.Server.Version}}' 2>/dev/null) || return 0
  if ! docker_engine_isolates_loopback_ports "$version"; then
    echo "⚠️ Docker Engine $version can let machines on your local network reach ports published on 127.0.0.1."
    echo "   Upgrade Docker Engine to 28.3.3 or later to keep port 3000 private to this server."
  fi
}

compose_ipv6_docs_url="https://formbricks.com/docs/self-hosting/setup/one-click#ipv6-visitors"

# Whether this Docker Engine gives a Compose network an IPv6 subnet by itself and routes IPv6 to containers with
# ip6tables. Both arrived in 27.0: before it, `enable_ipv6` without a subnet fails to create the network. Unlike
# the loopback check, an unknown version counts as too old, because a wrong guess here stops the stack from starting.
docker_engine_supports_ipv6_networks() {
  local version="${1%%[-+]*}"
  local major
  IFS=. read -r major _ <<<"$version"
  [[ "$major" =~ ^[0-9]+$ ]] && ((major >= 27))
}

# Whether the kernel has IPv6 on. Docker cannot create an IPv6 bridge on a host booted with ipv6.disable=1, and such
# a host has no IPv6 visitors anyway. Arguments: the proc root to read (default: /proc).
host_has_ipv6() {
  local proc_root="${1:-/proc}"
  [[ -f "$proc_root/net/if_inet6" ]] || return 1
  [[ "$(cat "$proc_root/sys/net/ipv6/conf/all/disable_ipv6" 2>/dev/null)" == "0" ]]
}

# Whether enable_compose_ipv6 is safe on this host. Says why not when Docker is what holds it back, since that is
# something the operator can fix. Arguments: the docker command to ask (default: sudo docker).
can_enable_compose_ipv6() {
  local docker_command=("$@")
  if [[ ${#docker_command[@]} -eq 0 ]]; then
    docker_command=(sudo docker)
  fi
  host_has_ipv6 || return 1
  local version
  version=$("${docker_command[@]}" version --format '{{.Server.Version}}' 2>/dev/null) || version=""
  if ! docker_engine_supports_ipv6_networks "$version"; then
    echo "ℹ️ Left IPv6 off on the Compose network: it needs Docker Engine 27.0 or later (found ${version:-unknown})."
    echo "   Until then, IPv6 visitors share one address for rate limits and logs: $compose_ipv6_docs_url"
    return 1
  fi
}

# Whether a Compose file has a top-level networks.default of its own: 0 when it does, 1 when it does not. Returns 2
# for a networks: written inline (flow style) without a default, which the rewrite below cannot add one to.
compose_file_sets_default_network() {
  awk '
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    /^networks:/ {
      in_networks=1
      child_indent=-1
      flow=($0 !~ /^networks:[[:space:]]*(#.*)?\r?$/)
      if (flow && $0 ~ /[{,][[:space:]]*["\047]?default["\047]?[[:space:]]*:/) found=1
      next
    }
    in_networks && /^[^[:space:]#]/ { in_networks=0 }
    # A flow mapping can continue on the lines below its key.
    in_networks && flow && /(^|[{,])[[:space:]]*["\047]?default["\047]?[[:space:]]*:/ { found=1 }
    in_networks && !flow && /^[ ]+[^[:space:]#]/ {
      if (child_indent < 0) child_indent=indentation($0)
      if (indentation($0) == child_indent && $0 ~ /^[ ]+["\047]?default["\047]?:/) found=1
    }
    END { exit(found ? 0 : (flow ? 2 : 1)) }
  ' "$1"
}

# Writes <file> to <output> with `default: enable_ipv6: true` under its top-level networks:, adding that block at
# the end when there is none. Only for a file compose_file_sets_default_network has said no to.
rewrite_compose_default_network_ipv6() {
  local file="$1"
  local output="$2"

  # Written into a `cp -p` copy so the result keeps the original's mode: the file holds secrets.
  if ! cp -p "$file" "$output"; then
    rm -f "$output"
    return 1
  fi
  local status=0
  # Two passes over the file: the first finds networks: and the indent of its entries, the second writes.
  awk '
    function indentation(line) {
      match(line, /[^ ]/)
      return RSTART - 1
    }
    function spaces(count,    result) {
      result=""
      while (count-- > 0) result=result " "
      return result
    }
    FNR == NR {
      if ($0 ~ /^networks:/) {
        header=FNR
        in_networks=1
      } else if (in_networks && $0 ~ /^[^[:space:]#]/) {
        in_networks=0
      } else if (in_networks && !child_indent && $0 ~ /^[ ]+[^[:space:]#]/) {
        child_indent=indentation($0)
      }
      next
    }
    { print }
    FNR == header {
      pad=spaces(child_indent ? child_indent : 2)
      print pad "default:"
      print pad pad "enable_ipv6: true"
    }
    END {
      if (!header) {
        print ""
        print "networks:"
        print "  default:"
        print "    enable_ipv6: true"
      }
    }
  ' "$file" "$file" >"$output" || status=$?
  if [[ $status -ne 0 ]]; then
    rm -f "$output"
  fi
  return "$status"
}

# Accepts the rendered project only when its default network has IPv6 on: the outcome the rewrite is for.
compose_default_network_has_ipv6() {
  local rendered
  rendered=$(render_compose_project "$1" --format json) || return 1
  # Services list the networks they join without enable_ipv6, so a match is the top-level default network. Its
  # object can hold flat objects of its own, such as the `"ipam":{}` Compose always renders.
  if ! printf '%s' "$rendered" | tr -d '[:space:]' |
    grep -qE '"default":\{([^{}]|\{[^{}]*\})*"enable_ipv6":true'; then
    echo "❌ The Compose files Docker Compose loads would not turn on IPv6 for the default network."
    return 1
  fi
}

# Prints the name of the project's default network and succeeds when that network exists. After `down`, that means a
# container from outside the project is still attached to it. Compose renders the network's name as its first key.
compose_default_network_in_use() {
  local name
  name=$(render_compose_project "$1" --format json | tr -d '[:space:]' |
    grep -oE '"default":\{"name":"[^"]+"' | head -n 1 | sed -E 's/.*"name":"([^"]+)"/\1/')
  [[ -n "$name" ]] && sudo docker network inspect "$name" >/dev/null 2>&1 && echo "$name"
}

# Turns on IPv6 for the Compose project's default network (ENG-3897). Docker forwards IPv6 to a container that has
# no IPv6 address through docker-proxy, which connects from the bridge gateway, so Traefik and the app saw every
# IPv6 visitor as that one gateway address: one shared rate-limit bucket, and the gateway in logs and response
# metadata. Once Traefik has an IPv6 address, Docker routes the connection with ip6tables and keeps the visitor's
# address. A networks.default the operator set, in the file or an override, is left alone. With "validate" (the
# update path) the file is backed up and restored if the project no longer renders or the network would not get
# IPv6. Returns 3 when there was nothing to change, 2 when a restore failed and the file must be restored by hand, or 4
# when the file was saved during the checks and stays as saved.
enable_compose_ipv6() {
  local compose_file="${1:-docker-compose.yml}"
  local mode="${2:-}"

  if [[ ! -f "$compose_file" ]]; then
    echo "❌ Cannot turn on IPv6 because $compose_file does not exist."
    return 1
  fi

  # The file to change is unknown when .env picks the files.
  if [[ "$mode" == "validate" ]] && env_sets_compose_file "$compose_file"; then
    echo "⚠️ .env sets COMPOSE_FILE, so the update cannot tell which file to turn on IPv6 in."
    return 1
  fi

  local file override_file network_status
  override_file="$(compose_override_file "$compose_file")"
  for file in "$compose_file" ${override_file:+"$override_file"}; do
    network_status=0
    compose_file_sets_default_network "$file" || network_status=$?
    if [[ $network_status -eq 0 ]]; then
      return 3
    elif [[ $network_status -eq 2 ]]; then
      echo "⚠️ $file writes networks: inline, so IPv6 cannot be turned on for you. Add enable_ipv6: true"
      echo "   under networks.default by hand: $compose_ipv6_docs_url"
      return 1
    fi
  done

  local temp_file="${compose_file}.tmp"
  if ! rewrite_compose_default_network_ipv6 "$compose_file" "$temp_file"; then
    echo "❌ Could not turn on IPv6 in $compose_file. Nothing was changed."
    return 1
  fi

  if [[ "$mode" != "validate" ]]; then
    # The installer has just written docker-compose.yml, so it needs no backup.
    if ! mv "$temp_file" "$compose_file"; then
      rm -f "$temp_file"
      echo "❌ Could not write $compose_file. It is unchanged."
      return 1
    fi
    echo "🌐 Turned on IPv6 for the Compose network, so IPv6 visitors keep their own address."
    return 0
  fi

  replace_compose_files_validated "$compose_file" compose_default_network_has_ipv6 \
    "$compose_file" "$temp_file" "${compose_file}.before-ipv6-network" || return $?

  echo "🌐 From this update on, the Compose network has IPv6, so IPv6 visitors keep their own address in rate limits"
  echo "   and logs. Changed: $compose_file (kept as $compose_file.before-ipv6-network)."
}

# The git ref holding the Cube model that matches the Formbricks image: its release tag when the image is pinned
# to one, stable for latest. Prints nothing when the image names no single release, such as a digest pin.
formbricks_release_ref() {
  local images tag

  images=$(sudo docker compose config --images 2>/dev/null | grep -E '^ghcr\.io/formbricks/formbricks([:@]|$)' | sort -u) || true
  # The app, migration and AuthZed services share the image; if they disagree there is no one release to match.
  [[ -n "$images" && "$images" != *$'\n'* ]] || return 0

  case "$images" in
    ghcr.io/formbricks/formbricks | ghcr.io/formbricks/formbricks:latest) echo "stable" ;;
    ghcr.io/formbricks/formbricks:*)
      # A tag that also carries a digest runs whatever the digest names, so it is not trusted as the release.
      tag="${images#ghcr.io/formbricks/formbricks:}"
      if [[ "$tag" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then echo "$tag"; fi
      ;;
  esac
}

has_bundled_cube_model() {
  local cube_file

  for cube_file in "${bundled_cube_files[@]}"; do
    [[ -f "$cube_file" ]] || return 1
  done
}

keep_current_cube_model() {
  local reason="$1"

  rm -rf cube/.download
  echo "⚠️ $reason, so the Cube model was left as it was. Once that is fixed, refresh it with:"
  # The updater is started from the directory above this one, so the command enters it first.
  echo "   cd $(printf '%q' "$(dirname "$PWD")") && ./formbricks.sh refresh-cube"
}

# Only install downloaded the Cube model, so an update kept serving the previous release's model to the new
# app, whose charts query members that model lacks (ENG-3951). The files are one model, so they change together
# or not at all: on any failure both stay as they were, which Cube still starts with. Returns 1 when the model
# was not refreshed.
refresh_bundled_cube_files() {
  local cube_file replaced_file release_ref files_url changed=false replaced=()
  # Both outside cube/schema, which Cube loads as a whole.
  local staging_dir="cube/.download" backup_dir="cube/previous"

  # Installations that run Cube elsewhere have no bundled model to refresh.
  has_bundled_cube_model || return 0

  release_ref=$(formbricks_release_ref)
  if [[ -z "$release_ref" ]]; then
    echo "⚠️ The Formbricks image is not pinned to latest or a release tag, so the Cube model files were left as they were."
    echo "   To match them to your image: https://formbricks.com/docs/self-hosting/advanced/migration#cube-model-files-for-docker"
    return 1
  fi
  files_url="https://raw.githubusercontent.com/formbricks/formbricks/$release_ref/docker"

  rm -rf "$staging_dir"
  for cube_file in "${bundled_cube_files[@]}"; do
    if ! { mkdir -p "$(dirname "$staging_dir/${cube_file#cube/}")" &&
      curl -fsSL -o "$staging_dir/${cube_file#cube/}" "$files_url/$cube_file"; }; then
      keep_current_cube_model "Could not download $cube_file from $release_ref"
      return 1
    fi
    cmp -s "$staging_dir/${cube_file#cube/}" "$cube_file" || changed=true
  done
  if [[ "$changed" == false ]]; then
    rm -rf "$staging_dir"
    return 0
  fi

  for cube_file in "${bundled_cube_files[@]}"; do
    if ! { mkdir -p "$(dirname "$backup_dir/${cube_file#cube/}")" &&
      cp -p "$cube_file" "$backup_dir/${cube_file#cube/}"; }; then
      keep_current_cube_model "Could not back up $cube_file to $backup_dir/"
      return 1
    fi
  done

  for cube_file in "${bundled_cube_files[@]}"; do
    if ! mv "$staging_dir/${cube_file#cube/}" "$cube_file"; then
      # Put back what was already replaced, so Cube never starts with half of each model.
      for replaced_file in "${replaced[@]}"; do
        if ! cp -p "$backup_dir/${replaced_file#cube/}" "$replaced_file"; then
          # The update still goes on: stopping here would leave all of Formbricks down, not just Cube.
          rm -rf "$staging_dir"
          echo "❌ Could not replace $cube_file or restore $replaced_file, so the Cube model files are from different releases. Once that is fixed, put the previous model back with:"
          echo "   cd $(printf '%q' "$PWD") && cp -p $backup_dir/${replaced_file#cube/} $replaced_file && sudo docker compose up -d --force-recreate cube"
          return 1
        fi
      done
      keep_current_cube_model "Could not replace $cube_file"
      return 1
    fi
    replaced+=("$cube_file")
  done

  rm -rf "$staging_dir"
  echo "✅ Updated the Cube model to $release_ref. Previous files: $backup_dir/"
}

refresh_cube_model() {
  echo "🔄 Refreshing the bundled Cube model..."
  cd formbricks

  if ! has_bundled_cube_model; then
    echo "This installation has no bundled Cube model to refresh."
    return 0
  fi
  if ! refresh_bundled_cube_files; then
    exit 1
  fi
  sudo docker compose up -d --force-recreate cube
  echo "🎉 Cube now serves the refreshed model."
}

update_formbricks() {
  echo "🔄 Updating Formbricks..."
  cd formbricks

  report_compose_file_left_aside docker-compose.yml "${COMPOSE_OVERRIDE_NAMES[@]}" || exit 1

  local compose_services
  if ! compose_services=$(sudo docker compose config --services); then
    echo "❌ Could not render docker-compose.yml. No images were pulled and no services were stopped." >&2
    echo "Fix the Compose error, run 'docker compose config', and retry the update." >&2
    exit 1
  fi

  if ! printf '%s\n' "$compose_services" | grep -Fxq "hub-worker"; then
    echo "⚠️ This installation does not contain the Hub worker service, so Hub webhook deliveries and enrichment jobs will stay queued."
    echo "Continuing the update. Adding the worker is recommended; from the next major release the updater will require it."
    echo "https://formbricks.com/docs/self-hosting/advanced/migration#hub-worker-for-docker"
  fi

  if ! grep -Eq '^  authzed-ops:$' docker-compose.yml || ! grep -Eq '^  spicedb:$' docker-compose.yml; then
    echo "❌ This installation does not yet contain the AuthZed v6 Compose services."
    echo "Your customized Compose file was not changed. Follow the v6 AuthZed migration guide before updating:"
    echo "https://formbricks.com/docs/self-hosting/advanced/authzed-operations#upgrade-an-existing-installation-to-v6"
    exit 1
  fi

  if ! grep -Eq '^FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true$' .env; then
    echo "❌ The AuthZed v6 migration has not been acknowledged for this installation."
    echo "Back up PostgreSQL, add the documented AuthZed services and secrets, then run the upgrade preparation."
    echo "After its final check is clean, set FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true in .env and retry."
    echo "https://formbricks.com/docs/self-hosting/advanced/authzed-operations#upgrade-an-existing-installation-to-v6"
    exit 1
  fi

  # Rewrites the operator's Compose file, so it runs only once every check that can stop the update has
  # passed: a failed gate must not leave them a modified file to reason about.
  migrate_legacy_valkey_image docker-compose.yml
  # After the same gates, and before the check below runs the new image in authzed-ops. A failure has already
  # restored the file, so it never holds back the update, unless a restore failed too.
  local ops_status=0
  migrate_authzed_ops_environment docker-compose.yml || ops_status=$?
  if [[ $ops_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the file above, then rerun it."
    exit 1
  elif [[ $ops_status -eq 3 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once docker-compose.yml is the version you want, rerun it."
    exit 1
  elif [[ $ops_status -ne 0 ]]; then
    echo "⚠️ Continuing the update with the authzed-ops service as it was. Before preparing an upgrade, see $authzed_ops_upgrade_note_url"
  fi

  sudo docker compose pull
  # Preparation is an explicit maintenance operation. Never run target-version
  # database migrations or schema/relationship writes against the still-running app.
  local check_status=0
  sudo docker compose --profile authzed-ops run --rm --no-deps authzed-ops upgrade check || check_status=$?
  if [[ $check_status -ne 0 ]]; then
    # The update stops here, before the running stack is touched: so a rewrite this run made goes back too, unless
    # the file was saved again since the rewrite (during the pull or the check). That edit is the operator's, and stays.
    if [[ -n "${authzed_ops_rewrite_backup:-}" ]]; then
      local restore_status=0
      restore_compose_file_if_unedited docker-compose.yml "$authzed_ops_rewrite_backup" "$authzed_ops_rewrite_cksum" ||
        restore_status=$?
      [[ $restore_status -eq 4 ]] && echo "   Reconcile the files above, then run the update again."
    fi
    report_stopped_upgrade_check "$check_status"
    exit "$check_status"
  fi
  # The pulled image may have no shell to start the migration with. Stops here, with the stack still running,
  # unless the service can run the migration in that image.
  local migrate_command_status=0
  migrate_formbricks_migrate_command docker-compose.yml || migrate_command_status=$?
  if [[ $migrate_command_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the file above, then rerun it."
    exit 1
  elif [[ $migrate_command_status -ne 0 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the formbricks-migrate service is changed, rerun it."
    exit 1
  fi
  # After the last gate that can stop the update, so the narrowing is never announced and then left unapplied:
  # the `up -d` below is what recreates the container with the new binding. A failure has already restored the
  # original files, so it never holds back the update itself, unless a restore failed too: then the files may not
  # start, so stop while the stack is still running.
  local port_status=0
  bind_formbricks_port_to_loopback docker-compose.yml validate || port_status=$?
  if [[ $port_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the files above, then rerun it."
    exit 1
  elif [[ $port_status -eq 4 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the files above are the versions you want, rerun it."
    exit 1
  elif [[ $port_status -ne 0 ]]; then
    echo "⚠️ Continuing the update with port 3000 published as before."
  fi
  warn_if_docker_exposes_loopback_ports
  # Same contract as the port step. The `down` below removes the network, so the `up` after it recreates it with IPv6.
  # 0 means this update changed the file; 3, that it left it alone.
  local ipv6_status=3
  if can_enable_compose_ipv6; then
    ipv6_status=0
    enable_compose_ipv6 docker-compose.yml validate || ipv6_status=$?
  fi
  if [[ $ipv6_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the files above, then rerun it."
    exit 1
  elif [[ $ipv6_status -eq 4 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the files above are the versions you want, rerun it."
    exit 1
  elif [[ $ipv6_status -ne 0 && $ipv6_status -ne 3 ]]; then
    echo "⚠️ Continuing the update with IPv6 left off on the Compose network."
  fi
  sudo docker compose down
  # `down` leaves the network in place while a container from outside the project is attached to it, and `up` cannot
  # then recreate it with IPv6: it fails and the stack stays down. Put the file back so `up` reuses the network.
  local network_in_use
  if [[ $ipv6_status -eq 0 ]] && network_in_use=$(compose_default_network_in_use docker-compose.yml); then
    if ! restore_compose_files docker-compose.yml docker-compose.yml.before-ipv6-network; then
      echo "❌ The stack is stopped. Restore docker-compose.yml as above, then run 'sudo docker compose up -d'."
      exit 1
    fi
    echo "⚠️ A container outside Formbricks is attached to the $network_in_use network, so it could not get IPv6."
    echo "   Continuing the update without it. Detach that container (see 'sudo docker network inspect"
    echo "   $network_in_use'), then rerun the update."
  fi
  # Past every gate and with Cube stopped, so the next start serves the release's model. A failed refresh leaves
  # the previous model, which Cube still starts with, so it never stops the update.
  refresh_bundled_cube_files || true
  # The bundled RustFS bootstrap re-applies the bucket policy on every start, so rewriting it here carries a
  # permission this release added to the policy of an installation that already has one.
  if [ -f rustfs-init.sh ]; then
    write_rustfs_init_script rustfs-init.sh
  fi
  if ! sudo docker compose up -d --wait postgres; then
    # With IPv6 just added and no network left behind, Docker could not create the network with it (no IPv6 subnet
    # free, say). Start once more from the previous file; any other failure stops the update as before.
    if [[ $ipv6_status -ne 0 ]] || compose_default_network_in_use docker-compose.yml >/dev/null; then
      exit 1
    fi
    if ! restore_compose_files docker-compose.yml docker-compose.yml.before-ipv6-network; then
      echo "❌ The stack is stopped. Restore docker-compose.yml as above, then run 'sudo docker compose up -d'."
      exit 1
    fi
    echo "⚠️ Docker could not create the Compose network with IPv6. Continuing the update without it."
    sudo docker compose up -d --wait postgres
  fi
  sudo docker compose run --rm --no-deps formbricks-migrate
  sudo docker compose up -d
  echo "🎉 Formbricks updated successfully!"
  echo "🎉 Check the status of Formbricks & Traefik with 'cd formbricks && sudo docker compose logs.'"
}

restart_formbricks() {
  echo "🔄 Restarting Formbricks..."
  cd formbricks
  sudo docker compose restart
  echo "🎉 Formbricks restarted successfully!"
}

# The failure report sends people to `logs` and `status`, so both ask the daemon the installer used, the same
# way it chose it: plain docker when that reaches a daemon (rootless Docker, say), else sudo docker.
select_formbricks_docker_command() {
  if ! configure_formbricks_docker_command; then
    echo "❌ Could not reach the Docker daemon with 'docker' or 'sudo docker'." >&2
    exit 1
  fi
}

get_logs() {
  echo "📃 Getting Formbricks logs..."
  cd formbricks
  select_formbricks_docker_command
  run_formbricks_docker_compose logs "$@"
}

get_status() {
  cd formbricks
  select_formbricks_docker_command
  run_formbricks_docker_compose ps --all
}

print_usage() {
  echo "Usage: ./formbricks.sh [install|update|stop|restart|status|logs [service...]|refresh-cube|cleanup-rustfs-init|uninstall]"
}

cleanup_rustfs_init() {
  echo "🧹 Cleaning up RustFS init service and references..."
  cd formbricks

  # Remove rustfs-init service block from docker-compose.yml
  awk '
    BEGIN{skip=0}
    /^services:[[:space:]]*$/ { print; next }
    /^  rustfs-init:/         { skip=1; next }
    /^  [A-Za-z0-9_-]+:/      { if (skip) skip=0 }
    { if (!skip) print }
  ' docker-compose.yml > tmp.yml && mv tmp.yml docker-compose.yml

  # Remove list-style init dependencies under depends_on (if any)
  if sed --version >/dev/null 2>&1; then
    sed -E -i '/^[[:space:]]*-[[:space:]]*rustfs-init[[:space:]]*$/d' docker-compose.yml
    sed -E -i '/^[[:space:]]*-[[:space:]]*minio-init[[:space:]]*$/d' docker-compose.yml
  else
    sed -E -i '' '/^[[:space:]]*-[[:space:]]*rustfs-init[[:space:]]*$/d' docker-compose.yml
    sed -E -i '' '/^[[:space:]]*-[[:space:]]*minio-init[[:space:]]*$/d' docker-compose.yml
  fi

  # Remove the mapping style depends_on entries for init jobs
  if sed --version >/dev/null 2>&1; then
    sed -i '/^[[:space:]]*rustfs-init:[[:space:]]*$/,/^[[:space:]]*condition:[[:space:]]*service_completed_successfully[[:space:]]*$/d' docker-compose.yml
    sed -i '/^[[:space:]]*minio-init:[[:space:]]*$/,/^[[:space:]]*condition:[[:space:]]*service_completed_successfully[[:space:]]*$/d' docker-compose.yml
  else
    sed -i '' '/^[[:space:]]*rustfs-init:[[:space:]]*$/,/^[[:space:]]*condition:[[:space:]]*service_completed_successfully[[:space:]]*$/d' docker-compose.yml
    sed -i '' '/^[[:space:]]*minio-init:[[:space:]]*$/,/^[[:space:]]*condition:[[:space:]]*service_completed_successfully[[:space:]]*$/d' docker-compose.yml
  fi

  # Remove any stopped init containers and restart without orphans
  docker compose rm -f -s rustfs-init >/dev/null 2>&1 || true
  docker compose rm -f -s minio-init >/dev/null 2>&1 || true
  docker compose up -d --remove-orphans

  echo "✅ RustFS init cleanup complete."
}

cleanup_minio_init() {
  cleanup_rustfs_init
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  case "$1" in
  install)
    install_formbricks
    ;;
  update)
    update_formbricks
    ;;
  stop)
    stop_formbricks
    ;;
  restart)
    restart_formbricks
    ;;
  status)
    get_status
    ;;
  logs)
    get_logs "${@:2}"
    ;;
  refresh-cube)
    refresh_cube_model
    ;;
  cleanup-rustfs-init)
    cleanup_rustfs_init
    ;;
  cleanup-minio-init)
    cleanup_minio_init
    ;;
  uninstall)
    uninstall_formbricks
    ;;
  "")
    echo "🚀 Executing default step of installing Formbricks"
    install_formbricks
    ;;
  -h | --help | help)
    print_usage
    ;;
  *)
    # Installing here would answer a mistyped command with a new installation.
    echo "❌ Unknown command: $1" >&2
    print_usage >&2
    exit 1
    ;;
  esac
fi
