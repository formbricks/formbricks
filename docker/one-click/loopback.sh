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
