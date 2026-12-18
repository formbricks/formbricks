#!/usr/bin/env bash

# Once the migration Job is gone (ttlSecondsAfterFinished), Hub's wait-for-formbricks-migration init
# container falls back to the persisted migration markers. It may only expect markers apply-migrations
# actually writes: deferred migrations never run, so expecting them kept every Hub pod created after the
# Job's TTL in Init forever (ENG-3948). This runs the rendered script itself against a fixture image.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CHART_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd -- "${CHART_DIR}/../.." && pwd)"
readonly SCRIPT_DIR CHART_DIR REPO_DIR
readonly DEFERRED_MIGRATION="20260928120000_eng_2404_backfill_remaining_embedded_data"
readonly DEFERRED_SCHEMA_MIGRATION="20260928120001_eng_2404_drop_survey_legacy_embedded_data_columns"

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

render() {
  local template="$1"
  shift
  helm template qa "${CHART_DIR}" \
    --set formbricks.webappUrl=https://qa.example.com \
    --show-only "templates/${template}" \
    "$@"
}

# The chart requires the phase helper from the image, so the database build has to emit it there.
grep -q '"scripts/migration-phases": resolve(__dirname, "src/scripts/migration-phases.ts")' \
  "${REPO_DIR}/packages/database/vite.config.ts" ||
  fail "packages/database must build scripts/migration-phases for the Hub migration wait"

# The Hub mirrors the maintenance phase because that is what the migration Job runs.
if render migration-job.yaml | grep -q -- '--phase'; then
  fail "The migration Job now passes --phase; update MIGRATION_PHASE in hub-deployment.yaml to match"
fi

# The fallback reads the app database after the migration Job and its Pod are gone.
with_ca="$(render hub-deployment.yaml \
  --set 'hub.extraVolumes[0].name=app-database-ca' \
  --set 'hub.extraVolumes[0].configMap.name=qa-app-database-ca' \
  --set 'hub.migration.waitForFormbricksMigration.extraVolumeMounts[0].name=app-database-ca' \
  --set 'hub.migration.waitForFormbricksMigration.extraVolumeMounts[0].mountPath=/etc/database-ca' \
  --set 'hub.migration.waitForFormbricksMigration.extraVolumeMounts[0].readOnly=true')"
waiter="$(sed -n '/- name: wait-for-formbricks-migration$/,/- name: hub-migrate$/p' <<<"${with_ca}")"
grep -q 'mountPath: /etc/database-ca' <<<"${waiter}" || fail "Hub's marker check must mount the database CA"
grep -q 'name: qa-app-database-ca' <<<"${with_ca}" || fail "Expected the configured CA ConfigMap volume"
[[ "$(grep -c 'mountPath: /etc/database-ca' <<<"${with_ca}")" == 1 ]] ||
  fail "The marker check's database CA mount must be scoped to the wait container"

# Hub's Go migration containers may use a different database URL from the marker check.
hub_ca_args=(
  --set 'hub.extraVolumes[0].name=hub-database-ca'
  --set 'hub.extraVolumes[0].configMap.name=qa-hub-database-ca'
  --set 'hub.extraVolumes[1].name=hub-runtime-pvc'
  --set 'hub.extraVolumes[1].persistentVolumeClaim.claimName=qa-hub-runtime-pvc'
  --set 'hub.migration.extraVolumeMounts[0].name=hub-database-ca'
  --set 'hub.migration.extraVolumeMounts[0].mountPath=/etc/hub-database-ca'
  --set 'hub.migration.extraVolumeMounts[0].readOnly=true'
)
for template in hub-deployment.yaml hub-migration-job.yaml; do
  hub_with_ca="$(render "${template}" "${hub_ca_args[@]}")"
  hub_migrate="$(sed -n '/- name: hub-migrate$/,/^      [a-z]/p' <<<"${hub_with_ca}")"
  grep -q 'mountPath: /etc/hub-database-ca' <<<"${hub_migrate}" ||
    fail "Hub's migration container in ${template} must mount its database CA"
  grep -q 'name: qa-hub-database-ca' <<<"${hub_with_ca}" || fail "Expected Hub's configured CA ConfigMap volume"
  if [[ "${template}" == hub-migration-job.yaml ]] && grep -q 'qa-hub-runtime-pvc' <<<"${hub_with_ca}"; then
    fail "Hub's pre-upgrade Job must omit volumes it does not mount"
  fi
done

backfill_args=(
  --set hub.embeddings.enabled=true
  --set hub.embeddingBackfill.enabled=true
  --set hub.embeddingBackfill.runId=qa-private-ca
)
[[ "$(render hub-embedding-backfill-job.yaml "${backfill_args[@]}")" == \
   "$(render hub-embedding-backfill-job.yaml "${backfill_args[@]}" "${hub_ca_args[@]}")" ]] ||
  fail "Migration mounts must leave an existing embedding backfill Job unchanged"
backfill_mount_args=(
  --set 'hub.embeddingBackfill.extraVolumeMounts[0].name=hub-database-ca'
  --set 'hub.embeddingBackfill.extraVolumeMounts[0].mountPath=/etc/hub-database-ca'
  --set 'hub.embeddingBackfill.extraVolumeMounts[0].readOnly=true'
)
backfill_with_ca="$(render hub-embedding-backfill-job.yaml "${backfill_args[@]}" "${hub_ca_args[@]}" "${backfill_mount_args[@]}")"
grep -q 'mountPath: /etc/hub-database-ca' <<<"${backfill_with_ca}" || fail "Hub's backfill Job must mount its database CA"
grep -q 'name: qa-hub-database-ca' <<<"${backfill_with_ca}" || fail "Expected the backfill CA ConfigMap volume"
if grep -q 'qa-hub-runtime-pvc' <<<"${backfill_with_ca}"; then
  fail "Hub's backfill Job must omit volumes it does not mount"
fi
# Existing long run IDs keep their Job names. A new run with mounts may not silently truncate its ID.
long_id=(--set hub.embeddingBackfill.runId=embeddings-backfill-canary)
render hub-embedding-backfill-job.yaml "${backfill_args[@]}" "${long_id[@]}" >/dev/null
if backfill_error="$(render hub-embedding-backfill-job.yaml "${backfill_args[@]}" "${hub_ca_args[@]}" \
  "${backfill_mount_args[@]}" "${long_id[@]}" 2>&1)"; then
  fail "A backfill Job with custom mounts must reject an ID that would be truncated"
fi
grep -q 'must fit in 20 characters after normalization' <<<"${backfill_error}" || fail "Expected a run ID length error"

render hub-deployment.yaml >"${tmp}/hub.yaml"
node - "${tmp}/hub.yaml" "${tmp}/wait.js" <<'JS'
const fs = require("node:fs");
const [rendered, out] = process.argv.slice(2);
const lines = fs.readFileSync(rendered, "utf8").split("\n");
const container = lines.findIndex((line) => /^\s+- name: wait-for-formbricks-migration$/.test(line));
const start = lines.findIndex((line, index) => index > container && /^\s+- \|-?$/.test(line));
if (container < 0 || start < 0) throw new Error("wait-for-formbricks-migration script not rendered");
const indent = /^\s*/.exec(lines[start + 1])[0];
const body = [];
for (const line of lines.slice(start + 1)) {
  if (line.trim() !== "" && !line.startsWith(indent)) break;
  body.push(line.slice(indent.length));
}
fs.writeFileSync(out, body.join("\n"));
JS

# The migration Job is already gone: every Kubernetes lookup is a 404, which sends the script to the markers.
cat >"${tmp}/fake-kubernetes.cjs" <<'JS'
const fs = require("node:fs");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount/";
const readFileSync = fs.readFileSync;
fs.readFileSync = (file, ...rest) =>
  String(file).startsWith(serviceAccount) ? "fixture" : readFileSync(file, ...rest);
https.request = (_options, callback) => {
  const request = new EventEmitter();
  request.end = () => {
    const response = new EventEmitter();
    response.statusCode = 404;
    response.setEncoding = () => {};
    callback(response);
    process.nextTick(() => {
      response.emit("data", '{"reason":"NotFound"}');
      response.emit("end");
    });
  };
  return request;
};
JS

# A fixture image tree: one schema and one data migration that ran, plus a deferred data and a deferred schema
# migration that apply-migrations never runs. QA_NEVER_APPLIED lists the markers the database lacks.
# phases: "yes" ships the helper, "no" predates it, "broken" ships one that fails to load.
make_image() {
  local root="$1" phases="$2" with_deferred="$3"
  local dist="${root}/packages/database/dist"
  mkdir -p "${dist}/src" "${dist}/scripts" "${dist}/migration/20250101000000_schema_one" \
    "${dist}/migration/20250101000001_data_one"
  printf '{"type":"module"}\n' >"${root}/packages/database/package.json"
  printf 'SELECT 1;\n' >"${dist}/migration/20250101000000_schema_one/migration.sql"
  printf 'export const dataOne = { type: "data", id: "data-one", name: "20250101000001_data_one" };\n' \
    >"${dist}/migration/20250101000001_data_one/migration.js"
  if [[ "${with_deferred}" == yes ]]; then
    mkdir -p "${dist}/migration/${DEFERRED_MIGRATION}" "${dist}/migration/${DEFERRED_SCHEMA_MIGRATION}"
    # Exported without a name, so the script falls back to the directory name to ask about its phase.
    printf 'export const deferred = { type: "data", id: "deferred-data" };\n' \
      >"${dist}/migration/${DEFERRED_MIGRATION}/migration.js"
    printf 'ALTER TABLE "Survey" DROP COLUMN "variables";\n' \
      >"${dist}/migration/${DEFERRED_SCHEMA_MIGRATION}/migration.sql"
  fi
  if [[ "${phases}" == yes ]]; then
    cat >"${dist}/scripts/migration-phases.cjs" <<JS
const deferred = new Set(["${DEFERRED_MIGRATION}", "${DEFERRED_SCHEMA_MIGRATION}"]);
exports.shouldRunMigration = (name, phase) => {
  if (phase !== "maintenance") throw new Error("Hub must mirror the migration Job's phase, got " + phase);
  return !deferred.has(name);
};
JS
  elif [[ "${phases}" == broken ]]; then
    printf 'throw new Error("broken phase helper");\n' >"${dist}/scripts/migration-phases.cjs"
  fi
  cat >"${dist}/src/prisma.cjs" <<'JS'
const neverApplied = new Set((process.env.QA_NEVER_APPLIED || "").split(",").filter(Boolean));
class PrismaClient {
  async $queryRaw(strings, requested) {
    const applied = requested.filter((marker) => !neverApplied.has(marker));
    return strings.join("?").includes("_prisma_migrations")
      ? applied.map((migration_name) => ({ migration_name }))
      : applied.map((id) => ({ id }));
  }
  async $disconnect() {}
}
module.exports = { Prisma: { join: (values) => values }, PrismaClient };
JS
  printf 'exports.createPrismaPgAdapter = () => ({ adapter: {} });\n' >"${dist}/src/prisma-adapter.cjs"
}

run_wait() {
  local root="$1" never_applied="$2"
  (
    cd "${root}"
    QA_NEVER_APPLIED="${never_applied}" \
      FORMBRICKS_MIGRATION_JOB_NAME=formbricks-migration \
      FORMBRICKS_MIGRATION_WAIT_MAX_ATTEMPTS=2 \
      FORMBRICKS_MIGRATION_WAIT_MISSING_JOB_MAX_ATTEMPTS=1 \
      FORMBRICKS_MIGRATION_WAIT_INTERVAL_SECONDS=1 \
      KUBERNETES_SERVICE_HOST=127.0.0.1 \
      NODE_OPTIONS="--require ${tmp}/fake-kubernetes.cjs" \
      node -e "$(cat "${tmp}/wait.js")"
  )
}

readonly started="all Formbricks migration success markers are present"

# 6.1 image: the deferred migrations have no markers, as on every real install, and Hub still starts.
make_image "${tmp}/current" yes yes
output="$(run_wait "${tmp}/current" "deferred-data,${DEFERRED_SCHEMA_MIGRATION}" 2>&1)" ||
  fail "Hub must start when only deferred migrations lack their markers:"$'\n'"${output}"
grep -q "${started}" <<<"${output}" || fail "Expected the marker fallback to start Hub:"$'\n'"${output}"

# Migrations the Job does run are still required: a missing marker of either kind keeps Hub waiting.
expect_waiting() {
  local missing="$1" message="$2"
  if output="$(run_wait "${tmp}/current" "${missing}" 2>&1)"; then
    fail "Hub must keep waiting while ${missing} lacks its marker:"$'\n'"${output}"
  fi
  grep -qF "${message}" <<<"${output}" || fail "Expected '${message}':"$'\n'"${output}"
}
expect_waiting data-one "Data migration markers are incomplete; 1 data migration(s) are missing."
expect_waiting 20250101000000_schema_one "Prisma migration markers are incomplete; 1 schema migration(s) are missing."

# Images that predate migration phases have no deferred migrations and no helper; Hub still starts.
make_image "${tmp}/older" no no
output="$(run_wait "${tmp}/older" "" 2>&1)" ||
  fail "Hub must start on an image without the phase helper:"$'\n'"${output}"
grep -q "Migration phases are not available in this image" <<<"${output}" ||
  fail "Expected the phase-helper fallback to be logged:"$'\n'"${output}"
grep -q "${started}" <<<"${output}" || fail "Expected the marker fallback to start Hub:"$'\n'"${output}"

# A helper that exists but fails to load must stop the wait, not quietly fall back to expecting every marker.
make_image "${tmp}/broken" broken yes
if output="$(run_wait "${tmp}/broken" "" 2>&1)"; then
  fail "Hub must not start when the phase helper fails to load:"$'\n'"${output}"
fi
grep -q "broken phase helper" <<<"${output}" || fail "Expected the helper's load error:"$'\n'"${output}"
if grep -q "Migration phases are not available in this image" <<<"${output}"; then
  fail "A broken phase helper must not be treated as a missing one:"$'\n'"${output}"
fi

printf 'Hub migration wait skips deferred migrations and still requires the ones that run\n'
