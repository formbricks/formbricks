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
