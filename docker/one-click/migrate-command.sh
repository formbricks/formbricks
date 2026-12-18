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
