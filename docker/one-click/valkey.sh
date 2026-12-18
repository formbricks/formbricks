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
