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
