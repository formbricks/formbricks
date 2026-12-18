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
