set -euo pipefail

chart="charts/formbricks"
render_dir="$(mktemp -d)"
trap 'rm -rf "$render_dir"' EXIT
bundled_model_spec='{"name":"qwen","enabled":true,"repository":"vllm/vllm-openai","tag":"v0.14.0","modelURL":"Qwen/Qwen3-14B-AWQ","replicaCount":1,"requestCPU":4,"requestMemory":"24Gi","limitCPU":8,"limitMemory":"32Gi","requestGPU":1,"requestGPUType":"nvidia.com/gpu","pvcStorage":"100Gi","runtimeClassName":"","shmSize":"8Gi","vllmConfig":{"maxModelLen":65536,"dtype":"float16","tensorParallelSize":1,"maxNumSeqs":8,"gpuMemoryUtilization":0.9,"extraArgs":[]},"lmcacheConfig":{"enabled":false},"keda":{"enabled":false}}'
single_bundled_model_spec="[$bundled_model_spec]"
multi_bundled_model_spec="$(jq -cn --argjson model "$bundled_model_spec" \
  '[($model | .name = "small" | .vllmConfig.maxModelLen = 32768), ($model | .name = "large")]')"
disabled_bundled_model_spec="$(jq -cn --argjson model "$bundled_model_spec" \
  '[($model | .name = "disabled-small" | .enabled = false | .vllmConfig.maxModelLen = 8192), ($model | .name = "large")]')"

# shellcheck source=../lib/assertions.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/../lib/assertions.sh"

expect_taxonomy_render_failure() {
  local name="$1"
  local pattern="$2"
  shift 2
  if helm template qa "$chart" \
    --set formbricks.webappUrl=https://qa.example.com \
    --set taxonomy.enabled=true \
    --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
    --set-string taxonomy.llm.contextWindowTokens=65536 \
    "$@" \
    --show-only templates/taxonomy-deployment.yaml \
    > "$render_dir/$name.yaml" 2>&1; then
    echo "Expected taxonomy render '$name' to fail" >&2
    exit 1
  fi
  grep -q "$pattern" "$render_dir/$name.yaml"
}

helm lint "$chart" --set formbricks.webappUrl=https://qa.example.com
bash charts/formbricks/tests/postgresql-overrides.sh
bash charts/formbricks/tests/cube-database.sh
bash charts/formbricks/tests/authzed-operations.sh
bash charts/formbricks/tests/client-ip-notes.sh
bash charts/formbricks/tests/email-verification-notes.sh
bash charts/formbricks/tests/setup-token-notes.sh
bash charts/formbricks/tests/authzed-security-context.sh
bash charts/formbricks/tests/authzed-hook-job-failures.sh
bash charts/formbricks/tests/embeddings-external.sh
bash charts/formbricks/tests/embeddings-image.sh
bash charts/formbricks/tests/envoy-gateway.sh
bash charts/formbricks/tests/envoy-valkey.sh
bash charts/formbricks/tests/envoy-valkey-access.sh
bash charts/formbricks/tests/envoy-crd-preflight.sh
bash charts/formbricks/tests/pdb-selectors.sh
bash charts/formbricks/tests/statefulset-claim-templates.sh
bash charts/formbricks/tests/taxonomy-llm-base-url.sh
bash charts/formbricks/tests/taxonomy-thinking.sh
bash charts/formbricks/tests/taxonomy-security-context.sh
bash charts/formbricks/tests/web-security-context.sh
bash charts/formbricks/tests/prometheus.sh
bash charts/formbricks/tests/migration-security-context.sh
bash charts/formbricks/tests/seccomp-profile.sh
bash charts/formbricks/tests/hub-migration-wait.sh
bash charts/formbricks/tests/hub-migration-deadline.sh

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/deployment.yaml > "$render_dir/deployment-default.yaml"
grep -q 'terminationGracePeriodSeconds: 30' "$render_dir/deployment-default.yaml"
if grep -q '^          lifecycle:$' "$render_dir/deployment-default.yaml"; then
  echo "Expected no lifecycle block in the default render" >&2
  exit 1
fi

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set 'deployment.extraVolumes[0].name=custom-ca' \
  --set 'deployment.extraVolumes[0].configMap.name=custom-ca' \
  --set 'deployment.extraVolumeMounts[0].name=custom-ca' \
  --set 'deployment.extraVolumeMounts[0].mountPath=/etc/ssl/formbricks-ca' \
  --set 'deployment.extraVolumeMounts[0].readOnly=true' \
  --show-only templates/deployment.yaml > "$render_dir/deployment-volumes.yaml"
test "$(grep -c 'name: custom-ca' "$render_dir/deployment-volumes.yaml")" -eq 3
test "$(grep -c 'mountPath: /etc/ssl/formbricks-ca' "$render_dir/deployment-volumes.yaml")" -eq 1
test "$(grep -c 'readOnly: true' "$render_dir/deployment-volumes.yaml")" -eq 1

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set deployment.terminationGracePeriodSeconds=60 \
  --set-json 'deployment.lifecycle={"preStop":{"exec":{"command":["sh","-c","sleep 30"]}}}' \
  --show-only templates/deployment.yaml > "$render_dir/deployment-lifecycle.yaml"
grep -q 'terminationGracePeriodSeconds: 60' "$render_dir/deployment-lifecycle.yaml"
grep -q '^          lifecycle:$' "$render_dir/deployment-lifecycle.yaml"
grep -q '^            preStop:$' "$render_dir/deployment-lifecycle.yaml"
grep -q -- '- sleep 30' "$render_dir/deployment-lifecycle.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/deployment.yaml > "$render_dir/formbricks-default.yaml"
if grep -q 'name: MCP_OAUTH_JWKS_URL' "$render_dir/formbricks-default.yaml"; then
  echo "MCP_OAUTH_JWKS_URL must remain opt-in"
  exit 1
fi

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set formbricks.mcpOauthJwksUrl=http://auth-internal:3000/custom/api/auth/jwks \
  --show-only templates/deployment.yaml > "$render_dir/formbricks-jwks-value.yaml"
grep -A1 'name: MCP_OAUTH_JWKS_URL' "$render_dir/formbricks-jwks-value.yaml" \
  | grep -q 'value: "http://auth-internal:3000/custom/api/auth/jwks"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set-string deployment.env.MCP_OAUTH_JWKS_URL=http://explicit:3000/api/auth/jwks \
  --show-only templates/deployment.yaml > "$render_dir/formbricks-jwks-env.yaml"
test "$(grep -c 'name: MCP_OAUTH_JWKS_URL' "$render_dir/formbricks-jwks-env.yaml")" -eq 1
grep -A1 'name: MCP_OAUTH_JWKS_URL' "$render_dir/formbricks-jwks-env.yaml" \
  | grep -q 'value: "http://explicit:3000/api/auth/jwks"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/cube-deployment.yaml > "$render_dir/cube-default.yaml"
grep -A1 'name: CUBEJS_EXTERNAL_DEFAULT' "$render_dir/cube-default.yaml" \
  | grep -q 'value: "false"'
grep -A1 'name: CUBEJS_DB_QUERY_TIMEOUT' "$render_dir/cube-default.yaml" \
  | grep -q 'value: "60s"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set-string cube.env.CUBEJS_EXTERNAL_DEFAULT=true \
  --show-only templates/cube-deployment.yaml > "$render_dir/cube-external.yaml"
grep -A1 'name: CUBEJS_EXTERNAL_DEFAULT' "$render_dir/cube-external.yaml" \
  | grep -q 'value: "true"'

if helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set cube.replicas=2 \
  --show-only templates/cube-deployment.yaml > "$render_dir/cube-invalid.yaml" 2>&1; then
  echo "Expected the in-memory Cube configuration with multiple replicas to fail" >&2
  exit 1
fi
grep -q 'CUBEJS_CACHE_AND_QUEUE_DRIVER=memory is only supported when cube.replicas=1' \
  "$render_dir/cube-invalid.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-worker-default.yaml"
grep -q 'max_attempts=120' "$render_dir/hub-worker-default.yaml"
grep -q 'timeout 5 wget --no-verbose --tries=1 --timeout=5 --spider' \
  "$render_dir/hub-worker-default.yaml"
grep -q 'Waiting for Hub API migrations and health check (attempt \$attempts/\$max_attempts)' \
  "$render_dir/hub-worker-default.yaml"
grep -q 'Hub API did not become healthy after \$max_attempts attempt(s)' \
  "$render_dir/hub-worker-default.yaml"
grep -q 'sleep 5' "$render_dir/hub-worker-default.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.worker.waitForApi.maxAttempts=3 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-worker-override.yaml"
grep -q 'max_attempts=3' "$render_dir/hub-worker-override.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.worker.waitForApi.enabled=false \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-worker-disabled.yaml"
expect_absent 'wait-for-hub-api' "$render_dir/hub-worker-disabled.yaml"
grep -q '/app/hub-worker' "$render_dir/hub-worker-disabled.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set-string hub.embeddings.background.batchMaxWaitMs=37 \
  --show-only templates/hub-deployment.yaml \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-embeddings-legacy.yaml"
test "$(grep -c 'http://formbricks-hub-embeddings:8080/v1' "$render_dir/hub-embeddings-legacy.yaml")" -eq 2
expect_absent 'hub-embeddings-background:8080/v1' "$render_dir/hub-embeddings-legacy.yaml"
grep -A1 'name: EMBEDDING_BATCH_SIZE' "$render_dir/hub-embeddings-legacy.yaml" | grep -q 'value: "1"'
grep -A1 'name: EMBEDDING_BATCH_MAX_WAIT_MS' "$render_dir/hub-embeddings-legacy.yaml" | grep -q 'value: "25"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --show-only templates/hub-deployment.yaml > "$render_dir/hub-embeddings-legacy-api.yaml"
expect_absent 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-legacy-api.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-embeddings-legacy-worker.yaml"
grep -A1 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-legacy-worker.yaml" | grep -q 'value: "false"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set-string hub.embeddings.background.maxConcurrent=24 \
  --set-string hub.embeddings.background.batchSize=8 \
  --set-string hub.embeddings.background.batchMaxWaitMs=25 \
  --set-string hub.embeddings.background.batchMaxInFlight=3 \
  --set-string hub.embeddings.background.httpDisableKeepAlives=true \
  --set hub.embeddings.background.persistence.storageClass=gp3 \
  --set hub.embeddings.background.autoscaling.enabled=true \
  --show-only templates/hub-deployment.yaml \
  --show-only templates/hub-worker-deployment.yaml \
  --show-only templates/hub-embeddings-background-statefulset.yaml \
  --show-only templates/hub-embeddings-background-service.yaml \
  --show-only templates/hub-hpa.yaml > "$render_dir/hub-embeddings-background.yaml"
test "$(grep -c 'http://formbricks-hub-embeddings:8080/v1' "$render_dir/hub-embeddings-background.yaml")" -eq 1
test "$(grep -c 'http://formbricks-hub-embeddings-background:8080/v1' "$render_dir/hub-embeddings-background.yaml")" -eq 1
grep -A1 'name: EMBEDDING_MAX_CONCURRENT' "$render_dir/hub-embeddings-background.yaml" | grep -q 'value: "24"'
grep -A1 'name: EMBEDDING_BATCH_SIZE' "$render_dir/hub-embeddings-background.yaml" | grep -q 'value: "8"'
grep -q '^kind: StatefulSet$' "$render_dir/hub-embeddings-background.yaml"
grep -q 'podManagementPolicy: Parallel' "$render_dir/hub-embeddings-background.yaml"
test "$(grep -c 'whenScaled: Retain' "$render_dir/hub-embeddings-background.yaml")" -eq 1
grep -q '^  volumeClaimTemplates:$' "$render_dir/hub-embeddings-background.yaml"
grep -q 'storageClassName: "gp3"' "$render_dir/hub-embeddings-background.yaml"
grep -A3 'kind: StatefulSet' "$render_dir/hub-embeddings-background.yaml" | grep -q 'hub-embeddings-background'
grep -q '^  minReplicas: 1$' "$render_dir/hub-embeddings-background.yaml"
grep -q '^  maxReplicas: 6$' "$render_dir/hub-embeddings-background.yaml"
grep -q 'stabilizationWindowSeconds: 900' "$render_dir/hub-embeddings-background.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set-string hub.embeddings.background.httpDisableKeepAlives=true \
  --show-only templates/hub-deployment.yaml > "$render_dir/hub-embeddings-background-api.yaml"
expect_absent 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-background-api.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set-string hub.embeddings.background.httpDisableKeepAlives=true \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-embeddings-background-worker.yaml"
grep -A1 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-background-worker.yaml" | grep -q 'value: "true"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set-string hub.embeddings.background.httpDisableKeepAlives=true \
  --set-string hub.env.EMBEDDING_HTTP_DISABLE_KEEP_ALIVES=true \
  --set-string hub.worker.env.EMBEDDING_HTTP_DISABLE_KEEP_ALIVES=false \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-embeddings-background-worker-override.yaml"
test "$(grep -c 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-background-worker-override.yaml")" -eq 1
grep -A1 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embeddings-background-worker-override.yaml" | grep -q 'value: "false"'

# Older Hub images do not implement the readiness command, so the default stays off.
if grep -q -- '--check-embedding-readiness' "$render_dir/hub-embeddings-background-worker.yaml"; then
  echo 'Embedding readiness probe unexpectedly enabled by default' >&2
  exit 1
fi
if grep -Eq 'name: EMBEDDING_PREFLIGHT_(TIMEOUT|INTERVAL|SUCCESS_TTL|SNOOZE)_SECONDS' "$render_dir/hub-embeddings-background-worker.yaml"; then
  echo 'Preflight timing unexpectedly overrides Hub Secret defaults' >&2
  exit 1
fi
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.worker.embeddingPreflight.timeoutSeconds=10 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-embedding-readiness.yaml"
grep -A5 '^          readinessProbe:$' "$render_dir/hub-embedding-readiness.yaml" | grep -q '^            exec:$'
grep -A5 '^          readinessProbe:$' "$render_dir/hub-embedding-readiness.yaml" | grep -q -- '--check-embedding-readiness'
grep -q 'name: hub-embedding-readiness' "$render_dir/hub-embedding-readiness.yaml"
grep -A1 'name: EMBEDDING_PREFLIGHT_TIMEOUT_SECONDS' "$render_dir/hub-embedding-readiness.yaml" | grep -q 'value: "10"'

