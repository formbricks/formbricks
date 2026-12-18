update_formbricks() {
  echo "🔄 Updating Formbricks..."
  cd formbricks

  report_compose_file_left_aside docker-compose.yml "${COMPOSE_OVERRIDE_NAMES[@]}" || exit 1

  local compose_services
  if ! compose_services=$(sudo docker compose config --services); then
    echo "❌ Could not render docker-compose.yml. No images were pulled and no services were stopped." >&2
    echo "Fix the Compose error, run 'docker compose config', and retry the update." >&2
    exit 1
  fi

  if ! printf '%s\n' "$compose_services" | grep -Fxq "hub-worker"; then
    echo "⚠️ This installation does not contain the Hub worker service, so Hub webhook deliveries and enrichment jobs will stay queued."
    echo "Continuing the update. Adding the worker is recommended; from the next major release the updater will require it."
    echo "https://formbricks.com/docs/self-hosting/advanced/migration#hub-worker-for-docker"
  fi

  if ! grep -Eq '^  authzed-ops:$' docker-compose.yml || ! grep -Eq '^  spicedb:$' docker-compose.yml; then
    echo "❌ This installation does not yet contain the AuthZed v6 Compose services."
    echo "Your customized Compose file was not changed. Follow the v6 AuthZed migration guide before updating:"
    echo "https://formbricks.com/docs/self-hosting/advanced/authzed-operations#upgrade-an-existing-installation-to-v6"
    exit 1
  fi

  if ! grep -Eq '^FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true$' .env; then
    echo "❌ The AuthZed v6 migration has not been acknowledged for this installation."
    echo "Back up PostgreSQL, add the documented AuthZed services and secrets, then run the upgrade preparation."
    echo "After its final check is clean, set FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true in .env and retry."
    echo "https://formbricks.com/docs/self-hosting/advanced/authzed-operations#upgrade-an-existing-installation-to-v6"
    exit 1
  fi

  # Rewrites the operator's Compose file, so it runs only once every check that can stop the update has
  # passed: a failed gate must not leave them a modified file to reason about.
  migrate_legacy_valkey_image docker-compose.yml
  # After the same gates, and before the check below runs the new image in authzed-ops. A failure has already
  # restored the file, so it never holds back the update, unless a restore failed too.
  local ops_status=0
  migrate_authzed_ops_environment docker-compose.yml || ops_status=$?
  if [[ $ops_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the file above, then rerun it."
    exit 1
  elif [[ $ops_status -eq 3 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once docker-compose.yml is the version you want, rerun it."
    exit 1
  elif [[ $ops_status -ne 0 ]]; then
    echo "⚠️ Continuing the update with the authzed-ops service as it was. Before preparing an upgrade, see $authzed_ops_upgrade_note_url"
  fi

  sudo docker compose pull
  # Preparation is an explicit maintenance operation. Never run target-version
  # database migrations or schema/relationship writes against the still-running app.
  local check_status=0
  sudo docker compose --profile authzed-ops run --rm --no-deps authzed-ops upgrade check || check_status=$?
  if [[ $check_status -ne 0 ]]; then
    # The update stops here, before the running stack is touched: so a rewrite this run made goes back too, unless
    # the file was saved again since the rewrite (during the pull or the check). That edit is the operator's, and stays.
    if [[ -n "${authzed_ops_rewrite_backup:-}" ]]; then
      local restore_status=0
      restore_compose_file_if_unedited docker-compose.yml "$authzed_ops_rewrite_backup" "$authzed_ops_rewrite_cksum" ||
        restore_status=$?
      [[ $restore_status -eq 4 ]] && echo "   Reconcile the files above, then run the update again."
    fi
    report_stopped_upgrade_check "$check_status"
    exit "$check_status"
  fi
  # The pulled image may have no shell to start the migration with. Stops here, with the stack still running,
  # unless the service can run the migration in that image.
  local migrate_command_status=0
  migrate_formbricks_migrate_command docker-compose.yml || migrate_command_status=$?
  if [[ $migrate_command_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the file above, then rerun it."
    exit 1
  elif [[ $migrate_command_status -ne 0 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the formbricks-migrate service is changed, rerun it."
    exit 1
  fi
  # After the last gate that can stop the update, so the narrowing is never announced and then left unapplied:
  # the `up -d` below is what recreates the container with the new binding. A failure has already restored the
  # original files, so it never holds back the update itself, unless a restore failed too: then the files may not
  # start, so stop while the stack is still running.
  local port_status=0
  bind_formbricks_port_to_loopback docker-compose.yml validate || port_status=$?
  if [[ $port_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the files above, then rerun it."
    exit 1
  elif [[ $port_status -eq 4 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the files above are the versions you want, rerun it."
    exit 1
  elif [[ $port_status -ne 0 ]]; then
    echo "⚠️ Continuing the update with port 3000 published as before."
  fi
  warn_if_docker_exposes_loopback_ports
  # Same contract as the port step. The `down` below removes the network, so the `up` after it recreates it with IPv6.
  # 0 means this update changed the file; 3, that it left it alone.
  local ipv6_status=3
  if can_enable_compose_ipv6; then
    ipv6_status=0
    enable_compose_ipv6 docker-compose.yml validate || ipv6_status=$?
  fi
  if [[ $ipv6_status -eq 2 ]]; then
    echo "❌ Stopped the update before touching the running stack. Restore the files above, then rerun it."
    exit 1
  elif [[ $ipv6_status -eq 4 ]]; then
    echo "❌ Stopped the update before touching the running stack. Once the files above are the versions you want, rerun it."
    exit 1
  elif [[ $ipv6_status -ne 0 && $ipv6_status -ne 3 ]]; then
    echo "⚠️ Continuing the update with IPv6 left off on the Compose network."
  fi
  sudo docker compose down
  # `down` leaves the network in place while a container from outside the project is attached to it, and `up` cannot
  # then recreate it with IPv6: it fails and the stack stays down. Put the file back so `up` reuses the network.
  local network_in_use
  if [[ $ipv6_status -eq 0 ]] && network_in_use=$(compose_default_network_in_use docker-compose.yml); then
    if ! restore_compose_files docker-compose.yml docker-compose.yml.before-ipv6-network; then
      echo "❌ The stack is stopped. Restore docker-compose.yml as above, then run 'sudo docker compose up -d'."
      exit 1
    fi
    echo "⚠️ A container outside Formbricks is attached to the $network_in_use network, so it could not get IPv6."
    echo "   Continuing the update without it. Detach that container (see 'sudo docker network inspect"
    echo "   $network_in_use'), then rerun the update."
  fi
  # Past every gate and with Cube stopped, so the next start serves the release's model. A failed refresh leaves
  # the previous model, which Cube still starts with, so it never stops the update.
  refresh_bundled_cube_files || true
  # The bundled RustFS bootstrap re-applies the bucket policy on every start, so rewriting it here carries a
  # permission this release added to the policy of an installation that already has one.
  if [ -f rustfs-init.sh ]; then
    write_rustfs_init_script rustfs-init.sh
  fi
  if ! sudo docker compose up -d --wait postgres; then
    # With IPv6 just added and no network left behind, Docker could not create the network with it (no IPv6 subnet
    # free, say). Start once more from the previous file; any other failure stops the update as before.
    if [[ $ipv6_status -ne 0 ]] || compose_default_network_in_use docker-compose.yml >/dev/null; then
      exit 1
    fi
    if ! restore_compose_files docker-compose.yml docker-compose.yml.before-ipv6-network; then
      echo "❌ The stack is stopped. Restore docker-compose.yml as above, then run 'sudo docker compose up -d'."
      exit 1
    fi
    echo "⚠️ Docker could not create the Compose network with IPv6. Continuing the update without it."
    sudo docker compose up -d --wait postgres
  fi
  sudo docker compose run --rm --no-deps formbricks-migrate
  sudo docker compose up -d
  echo "🎉 Formbricks updated successfully!"
  echo "🎉 Check the status of Formbricks & Traefik with 'cd formbricks && sudo docker compose logs.'"
}
