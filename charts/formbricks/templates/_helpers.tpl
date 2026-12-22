{{/*
Expand the name of the chart.
This function ensures that the chart name is either taken from `nameOverride` or defaults to `.Chart.Name`.
It also truncates the name to a maximum of 63 characters and removes trailing hyphens.
*/}}
{{- define "formbricks.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Hub resource name: base name truncated to 59 chars then "-hub" so the suffix is never lost (63 char limit).
*/}}
{{- define "formbricks.hubname" -}}
{{- $base := include "formbricks.name" . | trunc 59 | trimSuffix "-" }}
{{- printf "%s-hub" $base | trimSuffix "-" }}
{{- end }}

{{/*
Cube.js resource name.
*/}}
{{- define "formbricks.cubeName" -}}
{{- $base := include "formbricks.name" . | trunc 58 | trimSuffix "-" }}
{{- printf "%s-cube" $base | trimSuffix "-" }}
{{- end }}


{{/*
Define the application version to be used in labels.
The version is taken from `.Values.deployment.image.tag` if provided, otherwise it defaults to `.Chart.Version`.
It ensures the version only contains alphanumeric characters, underscores, dots, or hyphens, replacing any invalid characters with a hyphen.
*/}}
{{- define "formbricks.version" -}}
  {{- $appVersion := default .Chart.Version .Values.deployment.image.tag -}}
  {{- regexReplaceAll "[^a-zA-Z0-9_\\.\\-]" $appVersion "-" | trunc 63 | trimSuffix "-" -}}
{{- end }}


{{/*
Generate a chart name and version string to be used in Helm chart labels.
This follows the format: `<ChartName>-<ChartVersion>`, replacing `+` with `_` and truncating to 63 characters.
*/}}
{{- define "formbricks.chart" -}}
  {{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}


{{/*
Common labels applied to Kubernetes resources.
These labels help identify and manage the application.
*/}}
{{- define "formbricks.labels" -}}
helm.sh/chart: {{ include "formbricks.chart" . }}

# Selector labels
{{ include "formbricks.selectorLabels" . }}

# Application version label
{{- with include "formbricks.version" . }}
app.kubernetes.io/version: {{ . | quote }}
{{- end }}

# Managed by Helm
app.kubernetes.io/managed-by: {{ .Release.Service }}

# Part of label, defaults to the chart name if `partOfOverride` is not provided.
app.kubernetes.io/part-of: {{ .Values.partOfOverride | default (include "formbricks.name" .) }}
{{- end }}


{{/*
Selector labels used for identifying workloads in Kubernetes.
These labels ensure that selectors correctly map to the deployed resources.
*/}}
{{- define "formbricks.selectorLabels" -}}
app.kubernetes.io/name: {{ include "formbricks.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: {{ .Values.componentOverride | default (include "formbricks.name" .) }}
{{- end }}


{{/*
Renders a value that contains a Helm template.
Usage:
{{ include "formbricks.tplvalues.render" ( dict "value" .Values.path.to.the.Value "context" $) }}
This function allows rendering values dynamically.
*/}}
{{- define "formbricks.tplvalues.render" -}}
    {{- if typeIs "string" .value }}
        {{- tpl .value .context }}
    {{- else }}
        {{- tpl (.value | toYaml) .context }}
    {{- end }}
{{- end }}

{{/*
Render a Kubernetes EnvVar from chart env maps.
Scalar values become quoted string values. Map values are rendered as EnvVar fields,
which keeps advanced forms such as valueFrom supported.
*/}}
{{- define "formbricks.envVarValue" -}}
{{- $value := .value -}}
{{- if kindIs "map" $value -}}
{{- include "formbricks.tplvalues.render" (dict "value" $value "context" .context) -}}
{{- else if kindIs "invalid" $value -}}
value: ""
{{- else -}}
value: {{ include "formbricks.tplvalues.render" (dict "value" (toString $value) "context" .context) | trim | quote }}
{{- end -}}
{{- end }}

{{- define "formbricks.envVar" -}}
- name: {{ include "formbricks.tplvalues.render" (dict "value" .name "context" .context) }}
  {{- include "formbricks.envVarValue" (dict "value" .value "context" .context) | nindent 2 }}
{{- end }}

{{/*
Default OpenAI-compatible base URL for the bundled vLLM router.
*/}}
{{- define "formbricks.llmBaseUrl" -}}
{{- if .Values.llm.formbricks.baseUrl -}}
{{- include "formbricks.tplvalues.render" (dict "value" .Values.llm.formbricks.baseUrl "context" .) -}}
{{- else -}}
{{- printf "http://%s-router-service:%s/v1" .Release.Name (toString .Values.llm.routerSpec.servicePort) -}}
{{- end -}}
{{- end }}

{{/*
Allow the release namespace to be overridden.
If `namespaceOverride` is provided, it will be used; otherwise, it defaults to `.Release.Namespace`.
*/}}
{{- define "formbricks.namespace" -}}
{{- default .Release.Namespace .Values.namespaceOverride -}}
{{- end -}}

{{- define "formbricks.appSecretName" -}}
{{- printf "%s-app-secrets" (include "formbricks.name" .) -}}
{{- end }}

{{/*
Resolve bundled PostgreSQL connection details through the dependency's own helpers so every
consumer follows the same override and global-value precedence as the rendered Service.
*/}}
{{- define "formbricks.postgresqlPrimaryHost" -}}
{{- include "postgresql.v1.primary.fullname" .Subcharts.postgresql -}}
{{- end }}

{{- define "formbricks.postgresqlServicePort" -}}
{{- include "postgresql.v1.service.port" .Subcharts.postgresql -}}
{{- end }}

{{- define "formbricks.postgresqlUsername" -}}
{{- include "postgresql.v1.username" .Subcharts.postgresql | default "postgres" -}}
{{- end }}

{{- define "formbricks.postgresqlDatabase" -}}
{{- include "postgresql.v1.database" .Subcharts.postgresql -}}
{{- end }}

{{- /*
The Secret and keys the bundled server itself reads its passwords from (the subchart's
POSTGRES_PASSWORD and POSTGRES_POSTGRES_PASSWORD), so a consumer that references them authenticates
with whatever the server was initialised with, including under postgresql.auth.existingSecret and
global.postgresql overrides. userPasswordKey already resolves to the admin key when the bundled
username is `postgres`.
*/ -}}
{{- define "formbricks.postgresqlSecretName" -}}
{{- include "postgresql.v1.secretName" .Subcharts.postgresql -}}
{{- end }}

{{- define "formbricks.postgresqlUserPasswordKey" -}}
{{- /* Without existingSecret the subchart's userPasswordKey is always `password`, but its generated
      Secret only carries that key for a custom user; `postgres` lives under the admin key. */ -}}
{{- if eq (include "formbricks.postgresqlUsername" .) "postgres" -}}
{{- include "formbricks.postgresqlAdminPasswordKey" . -}}
{{- else -}}
{{- include "postgresql.v1.userPasswordKey" .Subcharts.postgresql -}}
{{- end -}}
{{- end }}

{{- define "formbricks.postgresqlAdminPasswordKey" -}}
{{- include "postgresql.v1.adminPasswordKey" .Subcharts.postgresql -}}
{{- end }}

{{- /*
Cube's connection to the bundled PostgreSQL, rendered ahead of cube.env so Cube reaches the database
the app uses without extra values. Cube 1.8's Postgres driver reads only the discrete CUBEJS_DB_HOST,
_PORT, _NAME, _USER and _PASS variables; it has no URL form.

A name set in cube.env replaces the default for that name, so no env name renders twice. The bundled
user and password are a pair, and both are left out when cube.env sets either of them or points
CUBEJS_DB_HOST elsewhere: the chart never pairs the bundled password with a user or host you chose.
Values supplied through cube.envFrom or the app Secret cannot override these, because Kubernetes gives
env precedence over envFrom; set them in cube.env instead (a valueFrom map is accepted).
*/ -}}
{{- define "formbricks.cubeBundledDatabaseEnv" -}}
{{- if .Values.postgresql.enabled -}}
{{- $userEnv := .Values.cube.env | default dict -}}
{{- $userCredentials := or (hasKey $userEnv "CUBEJS_DB_HOST") (hasKey $userEnv "CUBEJS_DB_USER") (hasKey $userEnv "CUBEJS_DB_PASS") -}}
{{- if not (hasKey $userEnv "CUBEJS_DB_HOST") }}
- name: CUBEJS_DB_HOST
  value: {{ include "formbricks.postgresqlPrimaryHost" . | quote }}
{{- end }}
{{- if not (hasKey $userEnv "CUBEJS_DB_PORT") }}
- name: CUBEJS_DB_PORT
  value: {{ include "formbricks.postgresqlServicePort" . | quote }}
{{- end }}
{{- if not (hasKey $userEnv "CUBEJS_DB_NAME") }}
- name: CUBEJS_DB_NAME
  value: {{ include "formbricks.postgresqlDatabase" . | default "postgres" | quote }}
{{- end }}
{{- if not $userCredentials }}
- name: CUBEJS_DB_USER
  value: {{ include "formbricks.postgresqlUsername" . | quote }}
- name: CUBEJS_DB_PASS
  valueFrom:
    secretKeyRef:
      name: {{ include "formbricks.postgresqlSecretName" . }}
      key: {{ include "formbricks.postgresqlUserPasswordKey" . }}
{{- end }}
{{- end -}}
{{- end }}

{{- define "formbricks.postgresqlAppPasswordKey" -}}
{{- if eq (include "formbricks.postgresqlUsername" .) "postgres" -}}
{{- "POSTGRES_ADMIN_PASSWORD" -}}
{{- else -}}
{{- "POSTGRES_USER_PASSWORD" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.authzedClusterName" -}}
{{- .Values.authzed.cluster.name | default (printf "%s-spicedb" (include "formbricks.name" .)) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{- define "formbricks.authzedManagedSecretName" -}}
{{- printf "%s-authzed" (include "formbricks.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{- define "formbricks.authzedAuthSecretName" -}}
{{- .Values.authzed.auth.existingSecret | default (include "formbricks.authzedManagedSecretName" .) -}}
{{- end }}

{{- define "formbricks.authzedDatastoreSecretName" -}}
{{- .Values.authzed.datastore.existingSecret | default (include "formbricks.authzedManagedSecretName" .) -}}
{{- end }}

{{- define "formbricks.authzedEndpoint" -}}
{{- if .Values.authzed.endpoint -}}
{{- .Values.authzed.endpoint -}}
{{- else if eq .Values.authzed.mode "selfHosted" -}}
{{- printf "%s:50051" (include "formbricks.authzedClusterName" .) -}}
{{- else if eq .Values.authzed.mode "external" -}}
{{- fail "authzed.endpoint is required when authzed.mode=external" -}}
{{- else -}}
{{- fail "authzed.mode must be one of: selfHosted, external" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.authzedInsecure" -}}
{{- if eq .Values.authzed.insecure nil -}}
{{- eq .Values.authzed.mode "selfHosted" -}}
{{- else -}}
{{- .Values.authzed.insecure -}}
{{- end -}}
{{- end }}

{{- define "formbricks.authzedPresharedKey" -}}
{{- /* Cluster-generated credentials are persisted through the managed Secret. Renderers without
      live Secret access must use authzed.auth.existingSecret, as documented in the chart README. */ -}}
{{- $secretName := include "formbricks.authzedManagedSecretName" . -}}
{{- $secret := lookup "v1" "Secret" .Release.Namespace $secretName -}}
{{- $secretData := dig "data" dict $secret -}}
{{- if index $secretData .Values.authzed.auth.tokenKey -}}
{{- index $secretData .Values.authzed.auth.tokenKey | b64dec -}}
{{- else -}}
{{- randAlphaNum 48 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.authzedDatabasePassword" -}}
{{- /* See formbricks.authzedPresharedKey for the offline-rendering persistence contract. */ -}}
{{- $secretName := include "formbricks.authzedManagedSecretName" . -}}
{{- $secret := lookup "v1" "Secret" .Release.Namespace $secretName -}}
{{- $secretData := dig "data" dict $secret -}}
{{- if index $secretData "database_password" -}}
{{- index $secretData "database_password" | b64dec -}}
{{- else -}}
{{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.redisName" -}}
{{- .Values.redis.fullnameOverride | default (printf "%s-redis" (include "formbricks.name" .)) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{- define "formbricks.redisMasterName" -}}
{{- printf "%s-master" (include "formbricks.redisName" .) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{- define "formbricks.redisHeadlessName" -}}
{{- printf "%s-headless" (include "formbricks.redisName" .) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{- define "formbricks.redisImage" -}}
{{- if .Values.redis.image.digest -}}
{{- printf "%s@%s" .Values.redis.image.repository .Values.redis.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.redis.image.repository .Values.redis.image.tag -}}
{{- end -}}
{{- end }}

{{- define "formbricks.redisSecretName" -}}
{{- .Values.redis.auth.existingSecret | default (include "formbricks.appSecretName" .) -}}
{{- end }}

{{- define "formbricks.redisSecretKey" -}}
{{- .Values.redis.auth.existingSecretPasswordKey | default "REDIS_PASSWORD" -}}
{{- end }}

{{- define "formbricks.migrationJobName" -}}
{{- printf "%s-migration" (include "formbricks.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{/*
Render the database environment shared by the migration readiness and migration containers.
Keeping this in one helper ensures both containers resolve DATABASE_URL and MIGRATE_DATABASE_URL identically.
*/}}
{{- define "formbricks.migrationEnvironment" -}}
{{- if or .Values.deployment.envFrom (or (and .Values.externalSecret.enabled (index .Values.externalSecret.files "app-secrets")) .Values.secret.enabled) }}
envFrom:
{{- if or .Values.secret.enabled (and .Values.externalSecret.enabled (index .Values.externalSecret.files "app-secrets")) }}
  - secretRef:
      name: {{ template "formbricks.name" . }}-app-secrets
{{- end }}
{{- range $value := .Values.deployment.envFrom }}
{{- if (eq .type "configmap") }}
  - configMapRef:
      {{- if .name }}
      name: {{ include "formbricks.tplvalues.render" ( dict "value" $value.name "context" $ ) }}
      {{- else if .nameSuffix }}
      name: {{ template "formbricks.name" $ }}-{{ include "formbricks.tplvalues.render" ( dict "value" $value.nameSuffix "context" $ ) }}
      {{- else }}
      name: {{ template "formbricks.name" $ }}
      {{- end }}
{{- end }}
{{- if (eq .type "secret") }}
  - secretRef:
      {{- if .name }}
      name: {{ include "formbricks.tplvalues.render" ( dict "value" $value.name "context" $ ) }}
      {{- else if .nameSuffix }}
      name: {{ template "formbricks.name" $ }}-{{ include "formbricks.tplvalues.render" ( dict "value" $value.nameSuffix "context" $ ) }}
      {{- else }}
      name: {{ template "formbricks.name" $ }}
      {{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- if .Values.deployment.env }}
env:
{{- range $key, $value := .Values.deployment.env }}
  {{- include "formbricks.envVar" (dict "name" $key "value" $value "context" $) | nindent 2 }}
{{- end }}
{{- end }}
{{- end }}

{{/*
"true" when deployment.containerSecurityContext makes the root filesystem read-only, otherwise empty. The web
Deployment and the migration Job run the same image under that context, so both mount writable paths on it.
*/}}
{{- define "formbricks.readOnlyRootFilesystem" -}}
{{- if dig "readOnlyRootFilesystem" false (default dict .Values.deployment.containerSecurityContext) -}}
true
{{- end -}}
{{- end }}

{{/*
Directory the Prisma migration runner stages migrations in. It must be writable wherever migrations run.
*/}}
{{- define "formbricks.prismaMigrationsStagingPath" -}}
/home/nextjs/packages/database/.prisma-migrations
{{- end }}

{{/*
Formbricks application image reference. A configured digest takes precedence over the tag.
*/}}
{{- define "formbricks.deploymentImage" -}}
{{- if .Values.deployment.image.digest -}}
{{- printf "%s@%s" .Values.deployment.image.repository .Values.deployment.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.deployment.image.repository (.Values.deployment.image.tag | default .Chart.AppVersion | default "latest") -}}
{{- end -}}
{{- end }}

{{- define "formbricks.hubSecretName" -}}
{{- default (include "formbricks.appSecretName" .) .Values.hub.existingSecret -}}
{{- end }}

{{- define "formbricks.hubMigrationWaitServiceAccountName" -}}
{{- printf "%s-migration-wait" (include "formbricks.hubname" .) | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{/*
Hub image reference. Pin by digest in production (hub.image.digest = "sha256:..."); falls back to
hub.image.tag for local/dev. All Hub workloads (deployment, init container, migration job, future
hub-worker) must use this helper so they cannot drift apart.
*/}}
{{- define "formbricks.hubImage" -}}
{{- if .Values.hub.image.digest -}}
{{- printf "%s@%s" .Values.hub.image.repository .Values.hub.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.hub.image.repository (.Values.hub.image.tag | default "latest") -}}
{{- end -}}
{{- end }}

{{/*
Hub embeddings (TEI) image reference, shared by the embeddings Deployment and the background
StatefulSet. An explicit hub.embeddings.image.digest wins. Otherwise the chart's default TEI image
gets the digest it was tested with: upstream rebuilds tags in place, and with IfNotPresent a bare tag
can leave nodes on different builds. A custom repository or tag never gets this digest, because it
would not exist for that image. When bumping the default tag in defaults/03-hub.yaml, replace this
entry with the new tag's image index digest and update tested_digest in tests/embeddings-image.sh.
Only sha256 digests are accepted, which is what OCI registries issue in practice.
Unlike the chart's other image digests, the default digest lives here, not in values.yaml, and the
tag stays in the reference: a values default would also apply to a repository-only override (a
pre-baked image) and make it unpullable.
*/}}
{{- define "formbricks.hubEmbeddingsImage" -}}
{{- $image := .Values.hub.embeddings.image -}}
{{- $repository := required "hub.embeddings.image.repository is required" $image.repository | toString -}}
{{- if kindIs "float64" $image.tag -}}
{{- fail "quote hub.embeddings.image.tag: it was parsed as a number, which loses its formatting" -}}
{{- end -}}
{{- $tag := required "hub.embeddings.image.tag is required" $image.tag | toString -}}
{{- if and (contains "@" $tag) (not (regexMatch "^[^@]+@sha256:[a-f0-9]{64}$" $tag)) -}}
{{- fail "a digest in hub.embeddings.image.tag must look like <tag>@sha256:<64 lowercase hex characters>" -}}
{{- end -}}
{{- $ref := printf "%s:%s" $repository $tag -}}
{{- $digest := "" -}}
{{- if not (kindIs "invalid" $image.digest) -}}
{{- $digest = toString $image.digest -}}
{{- end -}}
{{- if $digest -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $digest) -}}
{{- fail "hub.embeddings.image.digest must look like sha256:<64 lowercase hex characters>" -}}
{{- end -}}
{{- if contains "@" $tag -}}
{{- fail "set the digest in hub.embeddings.image.digest or hub.embeddings.image.tag, not both" -}}
{{- end -}}
{{- else -}}
{{- $tested := dict "ghcr.io/huggingface/text-embeddings-inference:cpu-1.10" "sha256:65757d88b73e0a897d63716e4069116e90789b3dd7524dab420133f175e3718f" -}}
{{- $digest = get $tested $ref -}}
{{- end -}}
{{- if $digest -}}
{{- printf "%s@%s" $ref $digest -}}
{{- else -}}
{{- $ref -}}
{{- end -}}
{{- end }}

{{/*
Hub worker resource name.
*/}}
{{- define "formbricks.hubWorkerName" -}}
{{- $base := include "formbricks.name" . | trunc 52 | trimSuffix "-" }}
{{- printf "%s-hub-worker" $base | trimSuffix "-" }}
{{- end }}

{{/*
Taxonomy service resource name.
*/}}
{{- define "formbricks.taxonomyName" -}}
{{- $base := include "formbricks.name" . | trunc 54 | trimSuffix "-" }}
{{- printf "%s-taxonomy" $base | trimSuffix "-" }}
{{- end }}

{{/*
Taxonomy service image reference. A configured digest takes precedence over the tag.
*/}}
{{- define "formbricks.taxonomyImage" -}}
{{- if .Values.taxonomy.image.digest -}}
{{- printf "%s@%s" .Values.taxonomy.image.repository .Values.taxonomy.image.digest -}}
{{- else -}}
{{- printf "%s:%s" .Values.taxonomy.image.repository (.Values.taxonomy.image.tag | default "latest") -}}
{{- end -}}
{{- end }}

{{/*
Taxonomy ServiceAccount name. Empty when the chart neither creates nor names one, so the pod keeps
the namespace default ServiceAccount.
*/}}
{{- define "formbricks.taxonomyServiceAccountName" -}}
{{- $serviceAccount := .Values.taxonomy.serviceAccount | default dict -}}
{{- if get $serviceAccount "create" -}}
{{- get $serviceAccount "name" | default (include "formbricks.taxonomyName" .) -}}
{{- else -}}
{{- get $serviceAccount "name" | default "" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyManagedSecretName" -}}
{{- printf "%s-secret" (include "formbricks.taxonomyName" .) -}}
{{- end }}

{{- define "formbricks.taxonomyAuthSecretName" -}}
{{- default (include "formbricks.taxonomyManagedSecretName" .) .Values.taxonomy.auth.existingSecret -}}
{{- end }}

{{- define "formbricks.taxonomyLlmSecretName" -}}
{{- default (include "formbricks.taxonomyManagedSecretName" .) .Values.taxonomy.llm.existingSecret -}}
{{- end }}

{{- define "formbricks.taxonomyVertexSecretName" -}}
{{- default (include "formbricks.taxonomyManagedSecretName" .) .Values.taxonomy.llm.vertex.existingSecret -}}
{{- end }}

{{- define "formbricks.taxonomyServiceUrl" -}}
{{- printf "http://%s:%v" (include "formbricks.taxonomyName" .) (.Values.taxonomy.service.port | default .Values.taxonomy.port) -}}
{{- end }}

{{/*
OpenAI-compatible endpoint for taxonomy: the rendered taxonomy.llm.baseUrl, else the bundled vLLM
router (llm.formbricks.baseUrl or the router Service) when llm.enabled=true. Each source fails with
its own message instead of rendering an empty TAXONOMY_LLM_BASE_URL: the raw-value guard in
taxonomy-deployment.yaml cannot see a templated value that renders empty or whitespace.
*/}}
{{- define "formbricks.taxonomyLlmBaseUrl" -}}
{{- if .Values.taxonomy.llm.baseUrl -}}
{{- $baseUrl := include "formbricks.tplvalues.render" (dict "value" .Values.taxonomy.llm.baseUrl "context" .) | trim -}}
{{- if not $baseUrl -}}
{{- fail "taxonomy.llm.baseUrl must render to a non-empty URL when taxonomy.llm.provider is 'openai-compatible'" -}}
{{- end -}}
{{- $baseUrl -}}
{{- else if .Values.llm.enabled -}}
{{- $baseUrl := include "formbricks.llmBaseUrl" . | trim -}}
{{- if not $baseUrl -}}
{{- fail "llm.formbricks.baseUrl must render to a non-empty URL when taxonomy uses the bundled vLLM router" -}}
{{- end -}}
{{- $baseUrl -}}
{{- else -}}
{{- fail "taxonomy.llm.baseUrl must render to a non-empty URL when taxonomy.llm.provider is 'openai-compatible'" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyServiceToken" -}}
{{- $secretName := include "formbricks.taxonomyManagedSecretName" . }}
{{- $secretKey := .Values.taxonomy.auth.serviceTokenKey | default "TAXONOMY_SERVICE_TOKEN" }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $secretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData $secretKey }}
    {{- index $secretData $secretKey | b64dec -}}
{{- else if .Values.taxonomy.auth.serviceToken }}
    {{- .Values.taxonomy.auth.serviceToken -}}
{{- else }}
    {{- randAlphaNum 48 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyHubInternalApiToken" -}}
{{- $secretName := include "formbricks.taxonomyManagedSecretName" . }}
{{- $secretKey := .Values.taxonomy.auth.hubInternalApiTokenKey | default "HUB_INTERNAL_API_TOKEN" }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $secretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData $secretKey }}
    {{- index $secretData $secretKey | b64dec -}}
{{- else if .Values.taxonomy.auth.hubInternalApiToken }}
    {{- .Values.taxonomy.auth.hubInternalApiToken -}}
{{- else }}
    {{- randAlphaNum 48 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyLlmApiKey" -}}
{{- $secretName := include "formbricks.taxonomyManagedSecretName" . }}
{{- $secretKey := .Values.taxonomy.llm.apiKeySecretKey | default "TAXONOMY_LLM_API_KEY" }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $secretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData $secretKey }}
    {{- index $secretData $secretKey | b64dec -}}
{{- else if .Values.taxonomy.llm.apiKey }}
    {{- .Values.taxonomy.llm.apiKey -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.taxonomyVertexCredentialsJson" -}}
{{- $secretName := include "formbricks.taxonomyManagedSecretName" . }}
{{- $secretKey := .Values.taxonomy.llm.vertex.credentialsJsonSecretKey | default "TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON" }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $secretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if .Values.taxonomy.llm.vertex.credentialsJson }}
    {{- .Values.taxonomy.llm.vertex.credentialsJson -}}
{{- else if index $secretData $secretKey }}
    {{- index $secretData $secretKey | b64dec -}}
{{- else }}
    {{- "" -}}
{{- end -}}
{{- end }}

{{/*
Hub env managed by taxonomy when the optional taxonomy service is enabled.
*/}}
{{- define "formbricks.taxonomyHubEnv" -}}
{{- $root := .root -}}
{{- if and $root.Values.taxonomy.enabled $root.Values.taxonomy.autoConfigureHub }}
- name: TAXONOMY_SERVICE_URL
  value: {{ include "formbricks.taxonomyServiceUrl" $root | quote }}
- name: TAXONOMY_SERVICE_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ include "formbricks.taxonomyAuthSecretName" $root }}
      key: {{ $root.Values.taxonomy.auth.serviceTokenKey | default "TAXONOMY_SERVICE_TOKEN" }}
- name: HUB_INTERNAL_API_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ include "formbricks.taxonomyAuthSecretName" $root }}
      key: {{ $root.Values.taxonomy.auth.hubInternalApiTokenKey | default "HUB_INTERNAL_API_TOKEN" }}
- name: TAXONOMY_STUCK_RUN_TIMEOUT_SECONDS
  value: {{ $root.Values.taxonomy.hubStaleRunTimeoutSeconds | quote }}
- name: TAXONOMY_REAPER_INTERVAL_SECONDS
  value: {{ $root.Values.taxonomy.hubReaperIntervalSeconds | quote }}
{{- end }}
{{- end }}

{{/*
Returns true when an env var is managed by taxonomy auto-configuration and should not be rendered from hub.env.
*/}}
{{- define "formbricks.taxonomyHubEnvManaged" -}}
{{- $key := .key -}}
{{- if has $key (list "TAXONOMY_SERVICE_URL" "TAXONOMY_SERVICE_TOKEN" "HUB_INTERNAL_API_TOKEN" "TAXONOMY_STUCK_RUN_TIMEOUT_SECONDS" "TAXONOMY_REAPER_INTERVAL_SECONDS") -}}
true
{{- end -}}
{{- end }}

{{/*
Returns true when an env var is managed by the taxonomy deployment and should not be rendered from taxonomy.env.
*/}}
{{- define "formbricks.taxonomyEnvManaged" -}}
{{- $key := .key -}}
{{- if has $key (list "APP_ENV" "HUB_INTERNAL_API_URL" "HUB_INTERNAL_API_TOKEN" "TAXONOMY_SERVICE_TOKEN" "TAXONOMY_LLM_PROVIDER" "TAXONOMY_LLM_MODEL" "TAXONOMY_LLM_BASE_URL" "TAXONOMY_LLM_API_KEY" "TAXONOMY_VERTEX_PROJECT" "TAXONOMY_VERTEX_LOCATION" "TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON" "TAXONOMY_VERTEX_THINKING_BUDGET" "TAXONOMY_VERTEX_THINKING_LEVEL" "TAXONOMY_LLM_TEMPERATURE" "TAXONOMY_LLM_STRUCTURED_OUTPUT_MODE" "TAXONOMY_LLM_CONTEXT_WINDOW_TOKENS" "TAXONOMY_LLM_LABEL_MAX_TOKENS" "TAXONOMY_LLM_TREE_MAX_TOKENS" "TAXONOMY_LLM_PROMPT_TOKEN_RESERVE" "TAXONOMY_LLM_PROVIDER_MAX_ATTEMPTS" "TAXONOMY_LLM_MAX_ATTEMPTS" "TAXONOMY_LLM_TIMEOUT_SECONDS" "HUB_CLIENT_TIMEOUT_SECONDS" "HUB_CLIENT_MAX_ATTEMPTS" "HUB_HEARTBEAT_INTERVAL_SECONDS" "TAXONOMY_RUN_TIMEOUT_SECONDS" "TAXONOMY_EMBEDDING_DIMENSION" "TAXONOMY_MIN_EMBEDDED_RECORDS" "TAXONOMY_MAX_RECORDS" "TAXONOMY_MAX_CLUSTERS" "TAXONOMY_RANDOM_SEED") -}}
true
{{- end -}}
{{- end }}

{{/*
Hub embeddings runtime resource name.
*/}}
{{- define "formbricks.hubEmbeddingsName" -}}
{{- $base := include "formbricks.name" . | trunc 48 | trimSuffix "-" }}
{{- printf "%s-hub-embeddings" $base | trimSuffix "-" }}
{{- end }}

{{/* Worker-only background embeddings runtime resource name. */}}
{{- define "formbricks.hubEmbeddingsBackgroundName" -}}
{{- $base := include "formbricks.name" . | trunc 37 | trimSuffix "-" }}
{{- printf "%s-hub-embeddings-background" $base | trimSuffix "-" }}
{{- end }}

{{/* Headless service for stable background StatefulSet identities. */}}
{{- define "formbricks.hubEmbeddingsBackgroundHeadlessName" -}}
{{- printf "%s-headless" (include "formbricks.hubEmbeddingsBackgroundName" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Secret used by Hub and the embeddings runtime for the embeddings API key.
*/}}
{{- define "formbricks.hubEmbeddingsSecretName" -}}
{{- default (printf "%s-secret" (include "formbricks.hubEmbeddingsName" .)) .Values.hub.embeddings.auth.existingSecret -}}
{{- end }}

{{/*
Secret used by the embeddings runtime for Hugging Face access.
*/}}
{{- define "formbricks.hubEmbeddingsHuggingFaceSecretName" -}}
{{- default (include "formbricks.hubEmbeddingsSecretName" .) .Values.hub.embeddings.huggingFace.existingSecret -}}
{{- end }}

{{/* Reject Hugging Face tokens that cannot be written into an externally managed auth secret. */}}
{{- define "formbricks.validateHubEmbeddingsHuggingFaceSecret" -}}
{{- if and .Values.hub.embeddings.auth.existingSecret .Values.hub.embeddings.huggingFace.token (not .Values.hub.embeddings.huggingFace.existingSecret) -}}
{{- fail "hub.embeddings.huggingFace.token cannot be stored when hub.embeddings.auth.existingSecret is set; put HF_TOKEN in the existing auth secret or set hub.embeddings.huggingFace.existingSecret" -}}
{{- end -}}
{{- end }}

{{/* Require explicit endpoints when the chart does not deploy the bundled TEI runtime. */}}
{{- define "formbricks.validateHubEmbeddingsRuntime" -}}
{{- if and .Values.hub.embeddings.enabled (not .Values.hub.embeddings.deployRuntime) -}}
  {{- if not .Values.hub.embeddings.baseUrl -}}
    {{- fail "hub.embeddings.baseUrl is required when hub.embeddings.enabled=true and hub.embeddings.deployRuntime=false" -}}
  {{- end -}}
  {{- if and .Values.hub.embeddings.background.enabled (not .Values.hub.embeddings.background.baseUrl) -}}
    {{- fail "hub.embeddings.background.baseUrl is required when background embeddings are enabled without the bundled runtime" -}}
  {{- end -}}
{{- end -}}
{{- end }}

{{/*
Model name Hub sends to the OpenAI-compatible embeddings endpoint.
*/}}
{{- define "formbricks.hubEmbeddingsServedModelName" -}}
{{- default .Values.hub.embeddings.model .Values.hub.embeddings.servedModelName -}}
{{- end }}

{{/*
OpenAI-compatible embeddings base URL used by Hub.
*/}}
{{- define "formbricks.hubEmbeddingsBaseURL" -}}
{{- if .Values.hub.embeddings.baseUrl -}}
{{- .Values.hub.embeddings.baseUrl -}}
{{- else -}}
{{- printf "http://%s:%v/v1" (include "formbricks.hubEmbeddingsName" .) (.Values.hub.embeddings.service.port | default .Values.hub.embeddings.port) -}}
{{- end -}}
{{- end }}

{{/* Worker-only OpenAI-compatible background embeddings base URL. */}}
{{- define "formbricks.hubEmbeddingsBackgroundBaseURL" -}}
{{- if .Values.hub.embeddings.background.baseUrl -}}
{{- .Values.hub.embeddings.background.baseUrl -}}
{{- else -}}
{{- printf "http://%s:%v/v1" (include "formbricks.hubEmbeddingsBackgroundName" .) (.Values.hub.embeddings.background.service.port | default .Values.hub.embeddings.port) -}}
{{- end -}}
{{- end }}

{{/*
Embedding API key value for the generated embeddings secret.
*/}}
{{- define "formbricks.hubEmbeddingsApiKey" -}}
{{- $secretName := include "formbricks.hubEmbeddingsSecretName" . }}
{{- $secretKey := .Values.hub.embeddings.auth.secretKey | default "EMBEDDING_PROVIDER_API_KEY" }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $secretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData $secretKey }}
    {{- index $secretData $secretKey | b64dec -}}
{{- else if .Values.hub.embeddings.auth.apiKey }}
    {{- .Values.hub.embeddings.auth.apiKey -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{/*
Shared Hub embedding env. These values are managed from hub.embeddings when the
self-hosted runtime is enabled so Hub API and Hub worker cannot drift.
*/}}
{{- define "formbricks.hubEmbeddingEnv" -}}
{{- $root := .root -}}
{{- $worker := .worker | default false -}}
{{- $env := .env | default (dict) -}}
{{- if $root.Values.hub.embeddings.enabled }}
- name: EMBEDDING_PROVIDER
  value: "openai"
- name: EMBEDDING_MODEL
  value: {{ include "formbricks.hubEmbeddingsServedModelName" $root | quote }}
- name: EMBEDDING_BASE_URL
  {{- if and $worker $root.Values.hub.embeddings.background.enabled }}
  value: {{ include "formbricks.hubEmbeddingsBackgroundBaseURL" $root | quote }}
  {{- else }}
  value: {{ include "formbricks.hubEmbeddingsBaseURL" $root | quote }}
  {{- end }}
- name: EMBEDDING_PROVIDER_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "formbricks.hubEmbeddingsSecretName" $root }}
      key: {{ $root.Values.hub.embeddings.auth.secretKey | default "EMBEDDING_PROVIDER_API_KEY" }}
- name: EMBEDDING_MAX_CONCURRENT
  {{- if and $worker $root.Values.hub.embeddings.background.enabled }}
  value: {{ $root.Values.hub.embeddings.background.maxConcurrent | quote }}
  {{- else }}
  value: {{ $root.Values.hub.embeddings.maxConcurrent | quote }}
  {{- end }}
- name: EMBEDDING_NORMALIZE
  value: {{ $root.Values.hub.embeddings.normalize | quote }}
{{- if $worker }}
- name: EMBEDDING_BATCH_SIZE
  value: {{ ternary $root.Values.hub.embeddings.background.batchSize "1" $root.Values.hub.embeddings.background.enabled | quote }}
- name: EMBEDDING_BATCH_MAX_WAIT_MS
  value: {{ ternary $root.Values.hub.embeddings.background.batchMaxWaitMs "25" $root.Values.hub.embeddings.background.enabled | quote }}
- name: EMBEDDING_BATCH_MAX_IN_FLIGHT
  value: {{ ternary $root.Values.hub.embeddings.background.batchMaxInFlight "1" $root.Values.hub.embeddings.background.enabled | quote }}
- name: EMBEDDING_HTTP_DISABLE_KEEP_ALIVES
  {{- if hasKey $env "EMBEDDING_HTTP_DISABLE_KEEP_ALIVES" }}
  value: {{ index $env "EMBEDDING_HTTP_DISABLE_KEEP_ALIVES" | quote }}
  {{- else }}
  value: {{ ternary $root.Values.hub.embeddings.background.httpDisableKeepAlives "false" $root.Values.hub.embeddings.background.enabled | quote }}
  {{- end }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Returns true when an env var is managed by hub.embeddings and should not be rendered from hub.env/worker.env.
*/}}
{{- define "formbricks.hubEmbeddingEnvManaged" -}}
{{- $key := .key -}}
{{- if has $key (list "EMBEDDING_PROVIDER" "EMBEDDING_MODEL" "EMBEDDING_BASE_URL" "EMBEDDING_PROVIDER_API_KEY" "EMBEDDING_MAX_CONCURRENT" "EMBEDDING_NORMALIZE" "EMBEDDING_BATCH_SIZE" "EMBEDDING_BATCH_MAX_WAIT_MS" "EMBEDDING_BATCH_MAX_IN_FLIGHT" "EMBEDDING_HTTP_DISABLE_KEEP_ALIVES") -}}
true
{{- end -}}
{{- end }}

{{/* External provider settings shared by Hub API and worker. */}}
{{- define "formbricks.hubEmbeddingClientEnv" -}}
{{- $root := .root -}}
{{- $cfg := $root.Values.hub.embeddingClient -}}
{{- if $cfg.enabled -}}
{{- if $root.Values.hub.embeddings.enabled -}}
{{- fail "hub.embeddingClient.enabled and hub.embeddings.enabled cannot both be true" -}}
{{- end -}}
{{- $provider := required "hub.embeddingClient.provider is required" $cfg.provider -}}
{{- $model := required "hub.embeddingClient.model is required" $cfg.model -}}
{{- if not (has $provider (list "openai" "google" "google-gemini")) -}}
{{- fail "hub.embeddingClient.provider must be openai, google, or google-gemini" -}}
{{- end -}}
{{- $base := $cfg.baseUrl -}}
{{- if .worker -}}
{{- $base = default (default $base $cfg.apiBaseUrl) $cfg.workerBaseUrl -}}
{{- else -}}
{{- $base = default $base $cfg.apiBaseUrl -}}
{{- end -}}
{{- range $name, $value := dict "baseUrl" $cfg.baseUrl "apiBaseUrl" $cfg.apiBaseUrl "workerBaseUrl" $cfg.workerBaseUrl -}}
{{- if $value -}}
{{- $parsed := urlParse $value -}}
{{- if or (not (has $parsed.scheme (list "http" "https"))) (not $parsed.hostname) $parsed.query $parsed.fragment $parsed.userinfo -}}
{{- fail (printf "hub.embeddingClient.%s must be an absolute http(s) URL without user info, query or fragment" $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and (ne $provider "openai") $base -}}
{{- fail "hub.embeddingClient base URL is supported only for openai" -}}
{{- end -}}
- name: EMBEDDING_PROVIDER
  value: {{ $provider | quote }}
- name: EMBEDDING_MODEL
  value: {{ $model | quote }}
{{- if $cfg.responseModel }}
- name: EMBEDDING_RESPONSE_MODEL
  value: {{ $cfg.responseModel | quote }}
{{- end }}
{{- if $base }}
- name: EMBEDDING_BASE_URL
  value: {{ $base | quote }}
{{- end }}
{{- if ne $provider "google-gemini" }}
- name: EMBEDDING_PROVIDER_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ required "hub.embeddingClient.auth.existingSecret is required" $cfg.auth.existingSecret | quote }}
      key: {{ $cfg.auth.secretKey | quote }}
{{- else }}
- name: EMBEDDING_GOOGLE_CLOUD_PROJECT
  value: {{ required "hub.embeddingClient.googleCloudProject is required" $cfg.googleCloudProject | quote }}
- name: EMBEDDING_GOOGLE_CLOUD_LOCATION
  value: {{ required "hub.embeddingClient.googleCloudLocation is required" $cfg.googleCloudLocation | quote }}
{{- end }}
{{- if .worker }}
- name: EMBEDDING_MAX_CONCURRENT
  value: {{ $cfg.maxConcurrent | quote }}
- name: EMBEDDING_JOB_TIMEOUT_SECONDS
  value: {{ $cfg.jobTimeoutSeconds | quote }}
- name: EMBEDDING_BATCH_SIZE
  value: {{ $cfg.batchSize | quote }}
- name: EMBEDDING_BATCH_MAX_WAIT_MS
  value: {{ $cfg.batchMaxWaitMs | quote }}
- name: EMBEDDING_BATCH_MAX_IN_FLIGHT
  value: {{ $cfg.batchMaxInFlight | quote }}
{{- end }}
- name: EMBEDDING_MAX_INPUT_BYTES
  {{- if or (kindIs "invalid" $cfg.maxInputBytes) (and (kindIs "string" $cfg.maxInputBytes) (eq $cfg.maxInputBytes "")) }}
  {{- fail "hub.embeddingClient.maxInputBytes is required" }}
  {{- end }}
  {{- $inputCap := toString $cfg.maxInputBytes }}
  {{- if or (not (regexMatch "^(0|[1-9][0-9]*)$" $inputCap)) (and (ne $inputCap "0") (lt (int $inputCap) 4)) }}
  {{- fail "hub.embeddingClient.maxInputBytes must be 0 or at least 4 bytes" }}
  {{- end }}
  value: {{ $cfg.maxInputBytes | quote }}
- name: EMBEDDING_NORMALIZE
  value: {{ $cfg.normalize | quote }}
{{- end -}}
{{- end }}

{{- define "formbricks.hubEmbeddingClientEnvManaged" -}}
{{- $cfg := .root.Values.hub.embeddingClient -}}
{{- $managed := list "EMBEDDING_PROVIDER" "EMBEDDING_MODEL" "EMBEDDING_MAX_INPUT_BYTES" "EMBEDDING_NORMALIZE" -}}
{{- $base := $cfg.baseUrl -}}
{{- if .worker -}}
  {{- $base = default (default $base $cfg.apiBaseUrl) $cfg.workerBaseUrl -}}
  {{- $managed = concat $managed (list "EMBEDDING_MAX_CONCURRENT" "EMBEDDING_JOB_TIMEOUT_SECONDS" "EMBEDDING_BATCH_SIZE" "EMBEDDING_BATCH_MAX_WAIT_MS" "EMBEDDING_BATCH_MAX_IN_FLIGHT") -}}
{{- else -}}
  {{- $base = default $base $cfg.apiBaseUrl -}}
{{- end -}}
{{- if $base -}}{{- $managed = append $managed "EMBEDDING_BASE_URL" -}}{{- end -}}
{{- if $cfg.responseModel -}}{{- $managed = append $managed "EMBEDDING_RESPONSE_MODEL" -}}{{- end -}}
{{- if eq $cfg.provider "google-gemini" -}}
  {{- $managed = concat $managed (list "EMBEDDING_GOOGLE_CLOUD_PROJECT" "EMBEDDING_GOOGLE_CLOUD_LOCATION") -}}
{{- else -}}
  {{- $managed = append $managed "EMBEDDING_PROVIDER_API_KEY" -}}
{{- end -}}
{{- if has .key $managed -}}
true
{{- end -}}
{{- end }}

{{/* Name of one deliberate embedding backfill run. */}}
{{- define "formbricks.hubEmbeddingBackfillName" -}}
{{- $runID := regexReplaceAll "[^a-z0-9-]+" (.Values.hub.embeddingBackfill.runId | lower) "-" | trunc 20 | trimAll "-" -}}
{{- printf "%s-embedding-backfill-%s" (include "formbricks.hubname" . | trunc 22 | trimSuffix "-") $runID | trunc 63 | trimSuffix "-" -}}
{{- end }}


{{- define "formbricks.postgresAdminPassword" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "POSTGRES_ADMIN_PASSWORD" }}
    {{- index $secretData "POSTGRES_ADMIN_PASSWORD" | b64dec -}}
{{- else }}
    {{- randAlphaNum 16 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.postgresUserPassword" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "POSTGRES_USER_PASSWORD" }}
    {{- index $secretData "POSTGRES_USER_PASSWORD" | b64dec -}}
{{- else }}
    {{- randAlphaNum 16 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.redisPassword" -}}
{{- $redisSecretName := include "formbricks.redisSecretName" . }}
{{- $redisSecretKey := include "formbricks.redisSecretKey" . }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $redisSecretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData $redisSecretKey }}
    {{- index $secretData $redisSecretKey | b64dec -}}
{{- else if eq $redisSecretName (include "formbricks.appSecretName" .) }}
    {{- randAlphaNum 16 -}}
{{- else }}
    {{- fail (printf "redis.auth.existingSecret %q must already exist in namespace %q and contain %s when secret.enabled=true so REDIS_URL can use the same password as the bundled Valkey server. Disable secret.enabled and provide app-secrets externally, or pre-create the Redis auth secret." $redisSecretName .Release.Namespace $redisSecretKey) -}}
{{- end -}}
{{- end }}

{{- define "formbricks.cronSecret" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "CRON_SECRET" }}
    {{- index $secretData "CRON_SECRET" | b64dec -}}
{{- else if and $secret (hasKey $secret "data") }}
    {{- fail (printf "Secret %q exists in namespace %q but is missing CRON_SECRET" (include "formbricks.appSecretName" .) .Release.Namespace) -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.encryptionKey" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "ENCRYPTION_KEY" }}
    {{- index $secretData "ENCRYPTION_KEY" | b64dec -}}
{{- else if and $secret (hasKey $secret "data") }}
    {{- fail (printf "Secret %q exists in namespace %q but is missing ENCRYPTION_KEY" (include "formbricks.appSecretName" .) .Release.Namespace) -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{/*
Resolve the auth secret, preferring the documented BETTER_AUTH_SECRET and accepting the legacy
NEXTAUTH_SECRET an existing release already stores. Reading the legacy key is what keeps `helm upgrade`
from minting a fresh secret on an instance installed before the rename — which would log every user out
and invalidate outstanding invite and verification links.

Include this ONCE per render and reuse the value: the final branch is `randAlphaNum`, so a second
`include` on a fresh install returns a different secret.
*/}}
{{- define "formbricks.authSecret" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "BETTER_AUTH_SECRET" }}
    {{- index $secretData "BETTER_AUTH_SECRET" | b64dec -}}
{{- else if index $secretData "NEXTAUTH_SECRET" }}
    {{- index $secretData "NEXTAUTH_SECRET" | b64dec -}}
{{- else if and $secret (hasKey $secret "data") }}
    {{- fail (printf "Secret %q exists in namespace %q but is missing BETTER_AUTH_SECRET (the legacy NEXTAUTH_SECRET is also accepted)" (include "formbricks.appSecretName" .) .Release.Namespace) -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.hubApiKey" -}}
{{- $hubSecretName := include "formbricks.hubSecretName" . }}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace $hubSecretName) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "HUB_API_KEY" }}
    {{- index $secretData "HUB_API_KEY" | b64dec -}}
{{- else if .Values.hub.existingSecret }}
    {{- fail (printf "hub.existingSecret %q must already exist in namespace %q and contain HUB_API_KEY when rendering the generated app secret. Disable secret.enabled and provide app-secrets externally, or pre-create the Hub secret." $hubSecretName .Release.Namespace) -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}

{{- define "formbricks.cubejsApiSecret" -}}
{{- $secret := (lookup "v1" "Secret" .Release.Namespace (include "formbricks.appSecretName" .)) }}
{{- $secretData := dig "data" dict $secret }}
{{- if index $secretData "CUBEJS_API_SECRET" }}
    {{- index $secretData "CUBEJS_API_SECRET" | b64dec -}}
{{- else }}
    {{- randAlphaNum 32 -}}
{{- end -}}
{{- end }}
{{- define "formbricks.envoy.gatewayClassName" -}}
{{- if .Values.envoy.formbricks.gatewayClass.name -}}
{{- .Values.envoy.formbricks.gatewayClass.name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s-envoy" .Release.Name (include "formbricks.namespace" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.envoy.gatewayName" -}}
{{- if .Values.envoy.formbricks.gateway.name -}}
{{- .Values.envoy.formbricks.gateway.name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-envoy-gateway" (include "formbricks.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.envoy.proxyName" -}}
{{- if .Values.envoy.formbricks.proxy.name -}}
{{- .Values.envoy.formbricks.proxy.name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-envoy-proxy" (include "formbricks.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.envoy.proxyServiceName" -}}
{{- if .Values.envoy.formbricks.proxy.service.name -}}
{{- .Values.envoy.formbricks.proxy.service.name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-envoy" (include "formbricks.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end }}

{{- define "formbricks.envoy.ingressHost" -}}
{{- if .Values.envoy.formbricks.ingress.host -}}
{{- tpl .Values.envoy.formbricks.ingress.host $ -}}
{{- else if and .Values.ingress.hosts (gt (len .Values.ingress.hosts) 0) -}}
{{- tpl (index .Values.ingress.hosts 0).host $ -}}
{{- end -}}
{{- end }}

{{- define "formbricks.envoy.defaultRedisUrl" -}}
{{- printf "%s:6379" .Values.envoyRedis.fullnameOverride -}}
{{- end }}

{{/*
Non-empty when Envoy rate-limit policies cover every route family the app would otherwise limit itself
(management, webhooks, client, v2 client, storage). Drives ENVOY_RATE_LIMITING_ENABLED: without it the app
keeps its own limiter, because its path matcher alone cannot tell whether a gateway is deployed.
*/}}
{{- define "formbricks.envoy.appRateLimitsDelegated" -}}
{{- $f := .Values.envoy.formbricks -}}
{{- if and .Values.envoy.enabled $f.policies.enabled $f.routes.v1Management $f.policies.v1Management $f.routes.v1Webhooks $f.policies.v1Webhooks $f.routes.v1Client $f.policies.v1Client $f.routes.v2Client $f.policies.v2Client $f.routes.storage $f.policies.storage -}}
true
{{- end -}}
{{- end -}}
