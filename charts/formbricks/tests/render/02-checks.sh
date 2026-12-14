helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.apiBaseUrl=http://foreground.example/v1 \
  --set hub.embeddingClient.workerBaseUrl=http://background.example/v1 \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --show-only templates/hub-deployment.yaml > "$render_dir/hub-external-embedding-api.yaml"
grep -q 'http://foreground.example/v1' "$render_dir/hub-external-embedding-api.yaml"
if grep -q 'http://background.example/v1' "$render_dir/hub-external-embedding-api.yaml"; then
  echo 'Background endpoint leaked into Hub API' >&2
  exit 1
fi
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.apiBaseUrl=http://foreground.example/v1 \
  --set hub.embeddingClient.workerBaseUrl=http://background.example/v1 \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-external-embedding-worker.yaml"
grep -q 'http://background.example/v1' "$render_dir/hub-external-embedding-worker.yaml"
if grep -q 'http://foreground.example/v1' "$render_dir/hub-external-embedding-worker.yaml"; then
  echo 'Foreground endpoint leaked into Hub worker' >&2
  exit 1
fi
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.apiBaseUrl=http://foreground.example/v1 \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.env.EMBEDDING_BASE_URL=http://wrong.example/v1 \
  --show-only templates/hub-deployment.yaml \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-single-endpoint.yaml"
test "$(grep -c 'value: "http://foreground.example/v1"' "$render_dir/hub-single-endpoint.yaml")" -eq 2
if grep -q 'http://wrong.example/v1' "$render_dir/hub-single-endpoint.yaml"; then
  echo 'Unmanaged embedding endpoint leaked into Hub API or worker' >&2
  exit 1
fi
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.apiBaseUrl=http://foreground.example/v1 \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingBackfill.enabled=true \
  --set hub.embeddingBackfill.runId=single-endpoint \
  --show-only templates/hub-embedding-backfill-job.yaml > "$render_dir/hub-single-endpoint-backfill.yaml"
grep -A1 'name: EMBEDDING_BASE_URL' "$render_dir/hub-single-endpoint-backfill.yaml" | grep -q 'value: "http://foreground.example/v1"'

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=google-gemini \
  --set hub.embeddingClient.model=gemini-embedding-001 \
  --set hub.embeddingClient.googleCloudProject=test-project \
  --set hub.embeddingClient.googleCloudLocation=europe-west3 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-vertex-embedding-worker.yaml"
grep -A1 'name: EMBEDDING_PROVIDER' "$render_dir/hub-vertex-embedding-worker.yaml" | grep -q 'value: "google-gemini"'
grep -q 'name: EMBEDDING_GOOGLE_CLOUD_PROJECT' "$render_dir/hub-vertex-embedding-worker.yaml"
if grep -q 'name: EMBEDDING_PROVIDER_API_KEY' "$render_dir/hub-vertex-embedding-worker.yaml"; then
  echo 'API key injected into Vertex worker' >&2
  exit 1
fi

helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=tei-model \
  --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.maxConcurrent=16 \
  --set hub.embeddingClient.batchSize=8 \
  --set hub.env.EMBEDDING_MAX_CONCURRENT=9 \
  --set hub.worker.env.EMBEDDING_BATCH_SIZE=4 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-external-embedding-tuning.yaml"
test "$(grep -c 'name: EMBEDDING_MAX_CONCURRENT' "$render_dir/hub-external-embedding-tuning.yaml")" -eq 1
test "$(grep -c 'name: EMBEDDING_BATCH_SIZE' "$render_dir/hub-external-embedding-tuning.yaml")" -eq 1
grep -A1 'name: EMBEDDING_MAX_CONCURRENT' "$render_dir/hub-external-embedding-tuning.yaml" | grep -q 'value: "16"'
grep -A1 'name: EMBEDDING_BATCH_SIZE' "$render_dir/hub-external-embedding-tuning.yaml" | grep -q 'value: "8"'

# Explicit timing values render once; worker env wins over common env and chart values.
helm template qa "$chart" \
  --set formbricks.webappUrl=https://qa.example.com \
  --set hub.worker.embeddingPreflight.timeoutSeconds=10 \
  --set hub.worker.embeddingPreflight.intervalSeconds=60 \
  --set hub.worker.embeddingPreflight.successTTLSeconds=120 \
  --set hub.worker.embeddingPreflight.snoozeSeconds=30 \
  --set hub.env.EMBEDDING_PREFLIGHT_TIMEOUT_SECONDS=11 \
  --set hub.worker.env.EMBEDDING_PREFLIGHT_TIMEOUT_SECONDS=12 \
  --set hub.env.EMBEDDING_PREFLIGHT_INTERVAL_SECONDS=61 \
  --set hub.worker.env.EMBEDDING_PREFLIGHT_SUCCESS_TTL_SECONDS=121 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-preflight-override.yaml"
test "$(grep -c 'name: EMBEDDING_PREFLIGHT_TIMEOUT_SECONDS' "$render_dir/hub-preflight-override.yaml")" -eq 1
grep -A1 'name: EMBEDDING_PREFLIGHT_TIMEOUT_SECONDS' "$render_dir/hub-preflight-override.yaml" | grep -q 'value: "12"'
test "$(grep -c 'name: EMBEDDING_PREFLIGHT_INTERVAL_SECONDS' "$render_dir/hub-preflight-override.yaml")" -eq 1
grep -A1 'name: EMBEDDING_PREFLIGHT_INTERVAL_SECONDS' "$render_dir/hub-preflight-override.yaml" | grep -q 'value: "61"'
test "$(grep -c 'name: EMBEDDING_PREFLIGHT_SUCCESS_TTL_SECONDS' "$render_dir/hub-preflight-override.yaml")" -eq 1
grep -A1 'name: EMBEDDING_PREFLIGHT_SUCCESS_TTL_SECONDS' "$render_dir/hub-preflight-override.yaml" | grep -q 'value: "121"'
test "$(grep -c 'name: EMBEDDING_PREFLIGHT_SNOOZE_SECONDS' "$render_dir/hub-preflight-override.yaml")" -eq 1
grep -A1 'name: EMBEDDING_PREFLIGHT_SNOOZE_SECONDS' "$render_dir/hub-preflight-override.yaml" | grep -q 'value: "30"'

expect_embedding_render_failure() {
  local name="$1" pattern="$2"
  shift 2
  if helm template qa "$chart" --set formbricks.webappUrl=https://qa.example.com \
    "$@" --show-only templates/hub-worker-deployment.yaml > "$render_dir/$name.yaml" 2>&1; then
    echo "Expected invalid embedding configuration '$name' to fail" >&2
    exit 1
  fi
  grep -q "$pattern" "$render_dir/$name.yaml"
}
expect_embedding_render_failure conflicting-modes 'cannot both be true' \
  --set hub.embeddings.enabled=true --set hub.embeddingClient.enabled=true \
  --set hub.embeddingClient.provider=openai --set hub.embeddingClient.model=model
expect_embedding_render_failure unsupported-provider 'provider must be' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=unsupported \
  --set hub.embeddingClient.model=model
expect_embedding_render_failure non-openai-base 'base URL is supported only for openai' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=google-gemini \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.baseUrl=https://example.com/v1
expect_embedding_render_failure missing-auth 'auth.existingSecret is required' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model
expect_embedding_render_failure missing-input-cap 'maxInputBytes is required' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.maxInputBytes=null
expect_embedding_render_failure tiny-input-cap 'maxInputBytes must be 0 or at least 4 bytes' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.maxInputBytes=3
expect_embedding_render_failure relative-provider-url 'apiBaseUrl must be an absolute http(s) URL' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.apiBaseUrl=relative/v1
expect_embedding_render_failure non-http-provider-url 'workerBaseUrl must be an absolute http(s) URL' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.workerBaseUrl=ftp://example.com/v1
expect_embedding_render_failure provider-url-userinfo 'baseUrl must be an absolute http(s) URL' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.baseUrl=http://user:pass@example.com/v1
expect_embedding_render_failure provider-url-query 'baseUrl must be an absolute http(s) URL' \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set 'hub.embeddingClient.baseUrl=http://example.com/v1?token=wrong'
helm template qa "$chart" --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.maxInputBytes=0 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-zero-input-cap.yaml"
grep -A1 'name: EMBEDDING_MAX_INPUT_BYTES' "$render_dir/hub-zero-input-cap.yaml" | grep -q 'value: "0"'
helm template qa "$chart" --set formbricks.webappUrl=https://qa.example.com \
  --set hub.embeddingClient.enabled=true --set hub.embeddingClient.provider=openai \
  --set hub.embeddingClient.model=model --set hub.embeddingClient.auth.existingSecret=embedding-key \
  --set hub.embeddingClient.maxInputBytes=4 \
  --show-only templates/hub-worker-deployment.yaml > "$render_dir/hub-minimum-input-cap.yaml"
grep -A1 'name: EMBEDDING_MAX_INPUT_BYTES' "$render_dir/hub-minimum-input-cap.yaml" | grep -q 'value: "4"'
expect_embedding_render_failure duplicate-readiness-mount 'conflicts with the embedding readiness mount' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --set 'hub.extraVolumeMounts[0].name=existing' \
  --set 'hub.extraVolumeMounts[0].mountPath=/run/hub'
expect_embedding_render_failure normalized-readiness-mount 'conflicts with the embedding readiness mount' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set 'hub.extraVolumeMounts[0].name=existing' \
  --set 'hub.extraVolumeMounts[0].mountPath=/run/./hub'
expect_embedding_render_failure invalid-preflight-interval 'intervalSeconds must be less than successTTLSeconds' \
  --set hub.worker.embeddingPreflight.intervalSeconds=120 \
  --set hub.worker.embeddingPreflight.successTTLSeconds=120
expect_embedding_render_failure old-readiness-0140-digest 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:967089f22585f3c3730e455b8b20885b0739f26b5ce5e034324658aa51d627f2
expect_embedding_render_failure old-readiness-0141-digest 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:3407fff46303c3c24091f2d0d0a3dbc94b8539ebd84a258575bcbf52bedda745
expect_embedding_render_failure old-readiness-0142-digest 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:0049b20fea8023b12dced414c731ba8dbf3d39aa7b3de738d5837222c9c7b2e0
expect_embedding_render_failure old-readiness-0140-tag 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest= \
  --set hub.image.tag=0.14.0
expect_embedding_render_failure old-readiness-0141-tag 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest= \
  --set hub.image.tag=0.14.1
expect_embedding_render_failure old-readiness-0142-tag 'Hub 0.14.0 through 0.14.2 do not support it' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest= \
  --set hub.image.tag=0.14.2
expect_embedding_render_failure relative-readiness-path 'path must be absolute' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --set hub.worker.embeddingReadiness.path=ready
expect_embedding_render_failure root-readiness-path 'path must be absolute' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --set hub.worker.embeddingReadiness.path=/ready
expect_embedding_render_failure traversal-readiness-path 'path must be absolute and canonical' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.worker.embeddingReadiness.path=/run/../app/ready
expect_embedding_render_failure duplicate-readiness-env 'HUB_EMBEDDING_READINESS_FILE is managed' \
  --set hub.worker.embeddingReadiness.enabled=true \
  --set hub.image.digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --set hub.env.HUB_EMBEDDING_READINESS_FILE=/tmp/ready

