set -e
legacy_valkey_image="valkey/valkey@sha256:12ba4f45a7c3e1d0f076acd616cb230834e75a77e8516dde382720af32832d6d"
multi_arch_valkey_image="valkey/valkey@sha256:1789cb9924bde095461d6d1f4543deefa5929aaff7808a86f4b8f0f275a60b91"
# v3.6.15 or later: before it, the buffering middleware on the auth routers turned an empty chunked response,
# such as the redirect every OAuth/SSO callback answers with, into a 500 (traefik#11568, ENG-3977).
# docker/traefik-auth-smoke.sh runs this image with the installer's static config and labels.
traefik_image="traefik:v3.6.25"
stable_docker_files_url="https://raw.githubusercontent.com/formbricks/formbricks/stable/docker"
# Where an operator prepares a minor or major upgrade of a Docker or one-click installation.
upgrade_preparation_url="https://formbricks.com/docs/self-hosting/upgrade/prepare#docker-and-one-click"
# Says how to prepare an upgrade from a Compose file whose authzed-ops service lacks the app's environment.
authzed_ops_upgrade_note_url="https://formbricks.com/docs/self-hosting/upgrade/versions/6.3-security-hardening#before-you-upgrade"
migrate_command_upgrade_note_url="https://formbricks.com/docs/self-hosting/upgrade/versions/6.4-runtime#the-formbricks-migrate-service"
# Cube reads its model from these files, bind-mounted out of the installation directory.
bundled_cube_files=("cube/cube.js" "cube/schema/FeedbackRecords.js")
# Resolved here, before install and update change into formbricks/: started as ./formbricks.sh, BASH_SOURCE holds a
# path relative to the directory the operator started it from (ENG-7042). Empty when the script was not read from a
# file, so no template is looked for.
formbricks_script_dir=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  formbricks_script_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi
