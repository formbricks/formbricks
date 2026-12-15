helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.apiBaseUrl=http://foreground.example/v1 \
  --set hub.embeddingClient.workerBaseUrl=http://background.example/v1 \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingBackfill.enabled=true \
  --set hub.embeddingBackfill.runId=provider-canary \
  --show-only templates/hub-embedding-backfill-job.yaml > "$render_dir/hub-external-embedding-backfill.yaml"
grep -A1 'name: EMBEDDING_PROVIDER' "$render_dir/hub-external-embedding-backfill.yaml" | grep -q 'value: "openai"'
grep -A1 'name: EMBEDDING_MODEL' "$render_dir/hub-external-embedding-backfill.yaml" | grep -q 'value: "tei-model"'
grep -A1 'name: EMBEDDING_BASE_URL' "$render_dir/hub-external-embedding-backfill.yaml" | grep -q 'value: "http://background.example/v1"'
if grep -q 'http://foreground.example/v1' "$render_dir/hub-external-embedding-backfill.yaml"; then
  echo 'Foreground endpoint leaked into embedding backfill' >&2
  exit 1
fi

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set hub.embeddings.background.persistence.enabled=false \
  --show-only templates/hub-embeddings-background-statefulset.yaml > "$render_dir/hub-embeddings-background-ephemeral.yaml"
grep -q '^      volumes:$' "$render_dir/hub-embeddings-background-ephemeral.yaml"
grep -q 'emptyDir: {}' "$render_dir/hub-embeddings-background-ephemeral.yaml"
expect_absent '^  volumeClaimTemplates:$' "$render_dir/hub-embeddings-background-ephemeral.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  > "$render_dir/hub-embedding-backfill-disabled.yaml"
expect_absent 'app.kubernetes.io/component: hub-embedding-backfill' "$render_dir/hub-embedding-backfill-disabled.yaml"

if helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddingBackfill.enabled=true \
  --show-only templates/hub-embedding-backfill-job.yaml > "$render_dir/hub-embedding-backfill-invalid.yaml" 2>&1; then
  echo "Expected an enabled embedding backfill without runId to fail" >&2
  exit 1
fi
grep -q 'hub.embeddingBackfill.runId is required' "$render_dir/hub-embedding-backfill-invalid.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddings.enabled=true \
  --set hub.embeddings.background.enabled=true \
  --set-string hub.embeddings.background.httpDisableKeepAlives=true \
  --set hub.embeddingBackfill.enabled=true \
  --set hub.embeddingBackfill.runId=eu-canary-001 \
  --set hub.embeddingBackfill.taxonomy=true \
  --set hub.embeddingBackfill.tenantId=tenant-a \
  --set hub.embeddingBackfill.countOnly=false \
  --set hub.embeddingBackfill.maxRecords=500 \
  --show-only templates/hub-embedding-backfill-job.yaml > "$render_dir/hub-embedding-backfill.yaml"
grep -q '^kind: Job$' "$render_dir/hub-embedding-backfill.yaml"
grep -q 'embedding-backfill-eu-canary-001' "$render_dir/hub-embedding-backfill.yaml"
grep -q -- '- --taxonomy' "$render_dir/hub-embedding-backfill.yaml"
grep -A1 -- '- --tenant-id' "$render_dir/hub-embedding-backfill.yaml" | grep -q -- '- "tenant-a"'
grep -A1 -- '- --max-records' "$render_dir/hub-embedding-backfill.yaml" | grep -q -- '- "500"'
test "$(grep -c 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embedding-backfill.yaml")" -eq 1
grep -A1 'name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES' "$render_dir/hub-embedding-backfill.yaml" | grep -q 'value: "true"'

# Existing Taxonomy auth secrets keep working without a new callback key on upgrade.
helm template qa "$chart" --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true --set taxonomy.auth.existingSecret=old-taxonomy-auth \
  --set taxonomy.llm.contextWindowTokens=65536 \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  > "$render_dir/taxonomy-policy-managed.yaml"
grep -q 'app.kubernetes.io/component: taxonomy-policy' "$render_dir/taxonomy-policy-managed.yaml"
test "$(grep -c 'name: TAXONOMY_ORGANIZATION_POLICY_TOKEN' "$render_dir/taxonomy-policy-managed.yaml")" -eq 2
test "$(grep -c 'name: formbricks-taxonomy-policy' "$render_dir/taxonomy-policy-managed.yaml")" -eq 3
helm template qa "$chart" --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true --set taxonomy.auth.existingSecret=old-taxonomy-auth \
  --set taxonomy.llm.contextWindowTokens=65536 \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  --set taxonomy.organizationPolicy.existingSecret=operator-policy \
  --set taxonomy.organizationPolicy.tokenKey=callback-key \
  > "$render_dir/taxonomy-policy-existing.yaml"
test "$(grep -c 'name: operator-policy' "$render_dir/taxonomy-policy-existing.yaml")" -eq 2
test "$(grep -c 'key: "callback-key"' "$render_dir/taxonomy-policy-existing.yaml")" -eq 2
expect_absent 'app.kubernetes.io/component: taxonomy-policy' "$render_dir/taxonomy-policy-existing.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.provider=openai-compatible \
  --set taxonomy.llm.model=operator-selected-model \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-openai-compatible.yaml"
grep -q 'terminationGracePeriodSeconds: 930' "$render_dir/taxonomy-openai-compatible.yaml"
grep -A4 'readinessProbe:' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'path: /health'
grep -A1 'name: TAXONOMY_LLM_PROVIDER' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "openai-compatible"'
grep -A1 'name: TAXONOMY_LLM_MODEL' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "operator-selected-model"'
grep -A1 'name: TAXONOMY_LLM_STRUCTURED_OUTPUT_MODE' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "auto"'
grep -A1 'name: TAXONOMY_LLM_CONTEXT_WINDOW_TOKENS' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "65536"'
grep -A1 'name: HUB_HEARTBEAT_INTERVAL_SECONDS' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "30"'
grep -A1 'name: TAXONOMY_RUN_TIMEOUT_SECONDS' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "900"'
grep -A1 'name: TAXONOMY_MAX_RECORDS' "$render_dir/taxonomy-openai-compatible.yaml" | grep -q 'value: "10000"'
expect_absent 'TAXONOMY_VERTEX_' "$render_dir/taxonomy-openai-compatible.yaml"
expect_absent 'TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON' "$render_dir/taxonomy-openai-compatible.yaml"
expect_absent 'name: AWS_REGION' "$render_dir/taxonomy-openai-compatible.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/hub-deployment.yaml > "$render_dir/taxonomy-hub-wiring.yaml"
grep -A1 'name: TAXONOMY_STUCK_RUN_TIMEOUT_SECONDS' "$render_dir/taxonomy-hub-wiring.yaml" | grep -q 'value: "1800"'
grep -A1 'name: TAXONOMY_REAPER_INTERVAL_SECONDS' "$render_dir/taxonomy-hub-wiring.yaml" | grep -q 'value: "60"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set llm.enabled=true \
  --set-json "llm.servingEngineSpec.modelSpec=$single_bundled_model_spec" \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.structuredOutputMode=json-schema \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-vllm.yaml"
grep -A1 'name: TAXONOMY_LLM_STRUCTURED_OUTPUT_MODE' "$render_dir/taxonomy-vllm.yaml" | grep -q 'value: "json-schema"'
grep -q 'router-service:8000/v1' "$render_dir/taxonomy-vllm.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set llm.enabled=true \
  --set-json "llm.servingEngineSpec.modelSpec=$multi_bundled_model_spec" \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.bundledModelSpecName=large \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-vllm-selected-model.yaml"
grep -q 'router-service:8000/v1' "$render_dir/taxonomy-vllm-selected-model.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set llm.enabled=true \
  --set-json "llm.servingEngineSpec.modelSpec=$disabled_bundled_model_spec" \
  --set taxonomy.enabled=true \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-vllm-disabled-model.yaml"
grep -q 'router-service:8000/v1' "$render_dir/taxonomy-vllm-disabled-model.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.provider=vertex-gemini \
  --set taxonomy.llm.model=gemini-2.5-flash \
  --set taxonomy.llm.vertex.project=example-project-id \
  --set taxonomy.llm.vertex.location=us-central1 \
  --set-string 'taxonomy.llm.vertex.credentialsJson={}' \
  --set-string taxonomy.llm.contextWindowTokens=1048576 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-vertex.yaml"
grep -A1 'name: TAXONOMY_LLM_PROVIDER' "$render_dir/taxonomy-vertex.yaml" | grep -q 'value: "vertex-gemini"'
grep -A1 'name: TAXONOMY_VERTEX_THINKING_BUDGET' "$render_dir/taxonomy-vertex.yaml" | grep -q 'value: "0"'
expect_absent 'name: TAXONOMY_LLM_BASE_URL' "$render_dir/taxonomy-vertex.yaml"
expect_absent 'name: TAXONOMY_LLM_API_KEY' "$render_dir/taxonomy-vertex.yaml"
expect_absent 'name: AWS_REGION' "$render_dir/taxonomy-vertex.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.provider=bedrock \
  --set taxonomy.llm.model=anthropic.claude-test \
  --set taxonomy.llm.bedrock.region=eu-central-1 \
  --set-json taxonomy.env=null \
  --set-string taxonomy.llm.contextWindowTokens=200000 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-bedrock.yaml"
grep -A1 'name: TAXONOMY_LLM_STRUCTURED_OUTPUT_MODE' "$render_dir/taxonomy-bedrock.yaml" | grep -q 'value: "auto"'
grep -A1 'name: AWS_REGION' "$render_dir/taxonomy-bedrock.yaml" | grep -q 'value: "eu-central-1"'
expect_absent 'TAXONOMY_VERTEX_' "$render_dir/taxonomy-bedrock.yaml"
expect_absent 'TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON' "$render_dir/taxonomy-bedrock.yaml"
expect_absent 'name: TAXONOMY_LLM_BASE_URL' "$render_dir/taxonomy-bedrock.yaml"
expect_absent 'name: TAXONOMY_LLM_API_KEY' "$render_dir/taxonomy-bedrock.yaml"
expect_absent 'serviceAccountName:' "$render_dir/taxonomy-bedrock.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.provider=bedrock \
  --set taxonomy.llm.model=anthropic.claude-test \
  --set taxonomy.llm.bedrock.region=eu-central-1 \
  --set-string taxonomy.llm.contextWindowTokens=200000 \
  --set taxonomy.serviceAccount.create=true \
  --set 'taxonomy.serviceAccount.annotations.eks\.amazonaws\.com/role-arn=arn:aws:iam::123456789012:role/taxonomy' \
  --set taxonomy.serviceAccount.additionalLabels.team=taxonomy \
  --show-only templates/taxonomy-deployment.yaml \
  --show-only templates/taxonomy-serviceaccount.yaml > "$render_dir/taxonomy-bedrock-irsa.yaml"
grep -q 'serviceAccountName: formbricks-taxonomy$' "$render_dir/taxonomy-bedrock-irsa.yaml"
grep -q 'eks.amazonaws.com/role-arn: arn:aws:iam::123456789012:role/taxonomy' "$render_dir/taxonomy-bedrock-irsa.yaml"
grep -q 'automountServiceAccountToken: false' "$render_dir/taxonomy-bedrock-irsa.yaml"
grep -q 'team: taxonomy' "$render_dir/taxonomy-bedrock-irsa.yaml"
expect_absent 'serviceAccountName:' "$render_dir/taxonomy-vertex.yaml"

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.llm.provider=bedrock \
  --set taxonomy.llm.model=operator-selected-bedrock-model \
  --set-json taxonomy.llm.bedrock=null \
  --set-string taxonomy.env.AWS_REGION=eu-central-1 \
  --set-string taxonomy.llm.contextWindowTokens=200000 \
  --show-only templates/taxonomy-deployment.yaml > "$render_dir/taxonomy-bedrock-null-map.yaml"
grep -A1 'name: AWS_REGION' "$render_dir/taxonomy-bedrock-null-map.yaml" | grep -q 'value: "eu-central-1"'

expect_taxonomy_render_failure \
  taxonomy-provider-invalid \
  "taxonomy.llm.provider must be" \
  --set taxonomy.llm.provider=unsupported-provider

expect_taxonomy_render_failure \
  taxonomy-model-missing \
  "taxonomy.llm.model is required" \
  --set-string taxonomy.llm.model=

expect_taxonomy_render_failure \
  taxonomy-context-missing \
  "taxonomy.llm.contextWindowTokens is required" \
  --set-string taxonomy.llm.contextWindowTokens=

expect_taxonomy_render_failure \
  taxonomy-openai-endpoint-missing \
  "taxonomy.llm.baseUrl or llm.enabled=true is required" \
  --set-string taxonomy.llm.baseUrl=

expect_taxonomy_render_failure \
  taxonomy-structured-output-invalid \
  "taxonomy.llm.structuredOutputMode must be" \
  --set taxonomy.llm.structuredOutputMode=unsupported-mode

expect_taxonomy_render_failure \
  taxonomy-grace-period-below-deadline \
  "taxonomy.terminationGracePeriodSeconds must be at least" \
  --set taxonomy.terminationGracePeriodSeconds=1

expect_taxonomy_render_failure \
  taxonomy-hub-stale-timeout-below-deadline \
  "taxonomy.hubStaleRunTimeoutSeconds must exceed" \
  --set-string taxonomy.hubStaleRunTimeoutSeconds=120

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set taxonomy.enabled=true \
  --set taxonomy.autoConfigureHub=false \
  --set taxonomy.llm.baseUrl=https://llm.example.com/v1 \
  --set-string taxonomy.llm.contextWindowTokens=65536 \
  --set-string taxonomy.hubStaleRunTimeoutSeconds=120 \
  --show-only templates/taxonomy-deployment.yaml > /dev/null

