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
