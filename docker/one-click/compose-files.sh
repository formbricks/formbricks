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

# Never replace a save that took the target while it was set aside. On filesystems without hard links,
# use a no-clobber rename. GNU mv -n can report success when it skipped the move, leaving the source in place.
place_compose_file_if_free() {
  ln -T "$1" "$2" 2>/dev/null || { mv -nT "$1" "$2" && [[ ! -e "$1" ]]; }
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
