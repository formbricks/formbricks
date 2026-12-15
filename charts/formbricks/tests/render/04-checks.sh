expect_taxonomy_render_failure \
  taxonomy-bedrock-region-missing \
  "taxonomy.llm.bedrock.region or taxonomy.env.AWS_REGION is required" \
  --set taxonomy.llm.provider=bedrock

expect_taxonomy_render_failure \
  taxonomy-bedrock-region-empty \
  "taxonomy.llm.bedrock.region or taxonomy.env.AWS_REGION is required" \
  --set taxonomy.llm.provider=bedrock \
  --set-string taxonomy.env.AWS_REGION=

expect_taxonomy_render_failure \
  taxonomy-service-account-annotations-without-create \
  "taxonomy.serviceAccount.annotations and additionalLabels apply only when" \
  --set 'taxonomy.serviceAccount.annotations.eks\.amazonaws\.com/role-arn=arn:aws:iam::123456789012:role/taxonomy'

expect_taxonomy_render_failure \
  taxonomy-service-account-labels-without-create \
  "taxonomy.serviceAccount.annotations and additionalLabels apply only when" \
  --set taxonomy.serviceAccount.additionalLabels.team=taxonomy

expect_taxonomy_render_failure \
  taxonomy-bedrock-region-conflict \
  "set either taxonomy.llm.bedrock.region or taxonomy.env.AWS_REGION" \
  --set taxonomy.llm.provider=bedrock \
  --set taxonomy.llm.bedrock.region=eu-central-1 \
  --set-string taxonomy.env.AWS_REGION=us-east-1

expect_taxonomy_render_failure \
  taxonomy-managed-env-conflict \
  "set taxonomy.heartbeatIntervalSeconds instead of taxonomy.env.HUB_HEARTBEAT_INTERVAL_SECONDS" \
  --set-string taxonomy.env.HUB_HEARTBEAT_INTERVAL_SECONDS=15

expect_taxonomy_render_failure \
  taxonomy-managed-hub-env-conflict \
  "set taxonomy.hubReaperIntervalSeconds instead of hub.env.TAXONOMY_REAPER_INTERVAL_SECONDS" \
  --set-string hub.env.TAXONOMY_REAPER_INTERVAL_SECONDS=30

expect_taxonomy_render_failure \
  taxonomy-vllm-model-selector-required \
  "taxonomy.llm.bundledModelSpecName is required when more than one bundled model is enabled" \
  --set llm.enabled=true \
  --set-string taxonomy.llm.baseUrl= \
  --set-json "llm.servingEngineSpec.modelSpec=$multi_bundled_model_spec"

expect_taxonomy_render_failure \
  taxonomy-vllm-model-selector-missing \
  "taxonomy.llm.bundledModelSpecName must identify exactly one enabled" \
  --set llm.enabled=true \
  --set-string taxonomy.llm.baseUrl= \
  --set taxonomy.llm.bundledModelSpecName=missing \
  --set-json "llm.servingEngineSpec.modelSpec=$multi_bundled_model_spec"

expect_taxonomy_render_failure \
  taxonomy-vllm-selected-context-invalid \
  "selected bundled vLLM maxModelLen must be >= taxonomy.llm.contextWindowTokens" \
  --set llm.enabled=true \
  --set-string taxonomy.llm.baseUrl= \
  --set taxonomy.llm.bundledModelSpecName=small \
  --set-json "llm.servingEngineSpec.modelSpec=$multi_bundled_model_spec"

expect_taxonomy_render_failure \
  taxonomy-vllm-context-not-numeric \
  "taxonomy.llm.contextWindowTokens must be a positive integer when taxonomy uses the bundled vLLM runtime" \
  --set llm.enabled=true \
  --set-string taxonomy.llm.baseUrl= \
  --set-string taxonomy.llm.contextWindowTokens=not-a-number \
  --set-json "llm.servingEngineSpec.modelSpec=$single_bundled_model_spec"

if helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set llm.enabled=true \
  --set taxonomy.enabled=true \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/taxonomy-deployment.yaml \
  > "$render_dir/taxonomy-vllm-context-invalid.yaml" 2>&1; then
  echo "Expected bundled vLLM context above maxModelLen to fail" >&2
  exit 1
fi
grep -q 'selected bundled vLLM maxModelLen must be >= taxonomy.llm.contextWindowTokens' \
  "$render_dir/taxonomy-vllm-context-invalid.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  --set-string taxonomy.maxRecords=50000 \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --set-string taxonomy.env.TAXONOMY_LLM_SUBTREE_MAX_CLUSTERS=30 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-upgrade.yaml"
grep -A1 'name: TAXONOMY_MAX_RECORDS' "$render_dir/taxonomy-upgrade.yaml" | grep -q 'value: "50000"'
grep -A1 'name: TAXONOMY_LLM_SUBTREE_MAX_CLUSTERS' "$render_dir/taxonomy-upgrade.yaml" | grep -q 'value: "30"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/hub-deployment.yaml \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-default.yaml"
expect_absent 'qa-hub-credentials' "$render_dir/hub-default.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set 'hub.extraVolumes[0].name=qa-hub-credentials' \
  --set 'hub.extraVolumes[0].secret.secretName=qa-hub-credentials' \
  --set 'hub.extraVolumeMounts[0].name=qa-hub-credentials' \
  --set 'hub.extraVolumeMounts[0].mountPath=/var/run/qa-credentials' \
  --set 'hub.extraVolumeMounts[0].readOnly=true' \
  --show-only templates/hub-deployment.yaml > "$render_dir/hub-api-volumes.yaml"
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set 'hub.extraVolumes[0].name=qa-hub-credentials' \
  --set 'hub.extraVolumes[0].secret.secretName=qa-hub-credentials' \
  --set 'hub.extraVolumeMounts[0].name=qa-hub-credentials' \
  --set 'hub.extraVolumeMounts[0].mountPath=/var/run/qa-credentials' \
  --set 'hub.extraVolumeMounts[0].readOnly=true' \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-worker-volumes.yaml"
for manifest in "$render_dir/hub-api-volumes.yaml" "$render_dir/hub-worker-volumes.yaml"; do
  test "$(grep -c 'secretName: qa-hub-credentials' "$manifest")" -eq 1
  test "$(grep -c 'mountPath: /var/run/qa-credentials' "$manifest")" -eq 1
  test "$(grep -c 'readOnly: true' "$manifest")" -eq 1
done

# ENG-2599: the app Secret carries the documented BETTER_AUTH_* keys and the legacy NEXTAUTH_*
# alias, and the secret MUST be the same value under both. formbricks.authSecret ends in
# `randAlphaNum`, so including it twice instead of resolving it once would emit two different
# secrets here and the legacy key would sign nothing the app ever verifies.
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/secrets.yaml > "$render_dir/app-secrets.yaml"

for key in BETTER_AUTH_SECRET NEXTAUTH_SECRET BETTER_AUTH_URL NEXTAUTH_URL; do
  test "$(grep -c "^  ${key}: " "$render_dir/app-secrets.yaml")" -eq 1
done
auth_secret="$(grep '^  BETTER_AUTH_SECRET: ' "$render_dir/app-secrets.yaml")"
legacy_secret="$(grep '^  NEXTAUTH_SECRET: ' "$render_dir/app-secrets.yaml")"
test "${auth_secret#*: }" = "${legacy_secret#*: }"
auth_url="$(grep '^  BETTER_AUTH_URL: ' "$render_dir/app-secrets.yaml")"
legacy_url="$(grep '^  NEXTAUTH_URL: ' "$render_dir/app-secrets.yaml")"
test "${auth_url#*: }" = "${legacy_url#*: }"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/migration-job.yaml > "$render_dir/default.yaml"

grep -q 'packages/database/dist/scripts/wait-for-database.js' "$render_dir/default.yaml"
grep -q 'packages/database/dist/scripts/apply-migrations.js' "$render_dir/default.yaml"
grep -q 'argocd.argoproj.io/sync-wave: "-1"' "$render_dir/default.yaml"
test "$(grep -c '^          image: ' "$render_dir/default.yaml")" -eq 2
test "$(grep '^          image: ' "$render_dir/default.yaml" | sort -u | wc -l | tr -d ' ')" -eq 1
test "$(grep -c 'name: formbricks-app-secrets' "$render_dir/default.yaml")" -eq 2
# The Job copies deployment.env, so the default render carries the chart's one default entry per container.
test "$(grep -c '^          env:$' "$render_dir/default.yaml")" -eq 2
test "$(grep -A2 '^          env:$' "$render_dir/default.yaml" | grep -c 'name: TRUSTED_PROXY_HOP_COUNT$')" -eq 2

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set migration.waitForDatabase.enabled=false \
  --show-only templates/migration-job.yaml > "$render_dir/disabled.yaml"
expect_absent 'wait-for-database' "$render_dir/disabled.yaml"
grep -q 'packages/database/dist/scripts/apply-migrations.js' "$render_dir/disabled.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set postgresql.enabled=false \
  --set-string postgresql.externalDatabaseUrl=postgresql://user:password@external-postgresql:5432/formbricks \
  --set authzed.mode=external \
  --set authzed.operator.install=false \
  --set authzed.endpoint=grpc.authzed.com:443 \
  --set authzed.auth.existingSecret=formbricks-authzed \
  --show-only templates/migration-job.yaml > "$render_dir/external.yaml"
grep -q 'packages/database/dist/scripts/wait-for-database.js' "$render_dir/external.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set-string deployment.env.MIGRATE_DATABASE_URL=postgresql://user:password@migrate-postgresql:5432/formbricks \
  --show-only templates/migration-job.yaml > "$render_dir/migrate-url.yaml"
test "$(grep -c 'name: MIGRATE_DATABASE_URL' "$render_dir/migrate-url.yaml")" -eq 2
test "$(grep -c '^          env:' "$render_dir/migrate-url.yaml")" -eq 2

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only charts/postgresql/templates/primary/statefulset.yaml > "$render_dir/postgresql.yaml"
grep -q 'argocd.argoproj.io/sync-wave: "-2"' "$render_dir/postgresql.yaml"

      # The render tests cannot execute the bootstrap SQL, and the SQL is where ENG-2390 actually
      # broke: an administrator holding the documented CREATEROLE and CREATEDB could not run
      # `CREATE DATABASE ... OWNER`. This runs the *rendered* script against real PostgreSQL, on both
      # sides of the 16 CREATEROLE change. It skips itself when Docker is unavailable, so the suite
      # stays runnable locally.
