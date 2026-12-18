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
