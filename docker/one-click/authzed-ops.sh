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
