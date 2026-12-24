# Compose configuration explanations

Runtime settings: [docker-compose.yml](docker-compose.yml).

## Explanation 2

```yaml
# The url of your Formbricks instance used in the admin panel
# Set this to your public-facing URL, e.g., example http://localhost:3000 or https://example.com
```

## Explanation 4

```yaml
# Legacy alias for BETTER_AUTH_URL, kept so an instance installed before the rename keeps working.
# Set BETTER_AUTH_URL on a new install; this one needs no value.
```

## Explanation 5

```yaml
# Optional comma-separated extra origins trusted for sign-in, and for dashboard writes from clients that
# send no Sec-Fetch-Site header. Browsers that send it must be same-origin with the app.
# BETTER_AUTH_TRUSTED_ORIGINS:
```

## Explanation 7

```yaml
# Signs session cookies and every invite, verification and email-change token.
# You can use: `openssl rand -hex 32` to generate one
```

## Explanation 8

```yaml
# Legacy alias for BETTER_AUTH_SECRET. An instance installed before the rename keeps its value here
# and nothing rewrites it, so this key stays supported indefinitely.
```

## Explanation 9

```yaml
# Encryption Key is used for 2FA & Single use URLs for Link Surveys
# You can use: $(openssl rand -hex 32) to generate one
```

## Explanation 10

```yaml
# API Secret for running cron jobs.
# You can use: $(openssl rand -hex 32) to generate a secure one
```

## Explanation 11

```yaml
# Redis URL for caching, rate limiting, and audit logging
# Set REDIS_URL in .env to use external Redis/Valkey. The bundled service still starts.
```

## Explanation 12

```yaml
# Formbricks Hub (port 8080): API key required. Use e.g. openssl rand -hex 32
```

## Explanation 13

```yaml
# Only Hub and taxonomy use these credentials. Keep these
# empty here so a shared docker/.env file cannot leak them into the web app.
```

## Explanation 14

```yaml
# Base URL the Formbricks app uses to reach Hub. Defaults to the internal Hub service.
```

## Explanation 15

```yaml
# Hub database URL (optional). Default: same Postgres as Formbricks. Set only if Hub uses a separate DB.
# HUB_DATABASE_URL:
```

## Explanation 17

```yaml
# Set the minimum log level(debug, info, warn, error, fatal)
# LOG_LEVEL: info
```

## Explanation 19

```yaml
# Enterprise License Key (More info at: https://formbricks.com/docs/self-hosting/advanced/license)
# Required to access Enterprise-only features
# ENTERPRISE_LICENSE_KEY:
```

## Explanation 21

```yaml
# Email Configuration
# MAIL_FROM:
# MAIL_FROM_NAME:
# SMTP_HOST:
# SMTP_PORT:
# SMTP_USER:
# SMTP_PASSWORD:
# SMTP_AUTHENTICATED:
```

## Explanation 22

```yaml
# Set to 1 for implicit TLS (typically port 465).
# SMTP_SECURE_ENABLED:
```

## Explanation 23

```yaml
# Set to 1 to require STARTTLS for explicit TLS (typically port 587). Default is 0 for local relays.
# SMTP_REQUIRE_TLS: 1
```

## Explanation 24

```yaml
# Keep certificate verification enabled in production (default is 1). If your SMTP server uses a private CA,
# mount the CA and configure NODE_EXTRA_CA_CERTS instead of setting this to 0.
# SMTP_REJECT_UNAUTHORIZED_TLS: 1
```

## Explanation 26

```yaml
# Once SMTP works, set EMAIL_VERIFICATION_DISABLED=0 in .env to verify new signups.
```

## Explanation 27

```yaml
# Once SMTP works, set PASSWORD_RESET_DISABLED=0 in .env to enable password resets.
```

## Explanation 28

```yaml
# Optional: choose the token that creating the first administrator requires (min. 16 characters). When unset,
# Formbricks generates one: docker compose logs formbricks | grep setup_token
# SETUP_TOKEN:
```

## Explanation 29

```yaml
# Set the below to 1 to disable logins with email
# EMAIL_AUTH_DISABLED:
```

## Explanation 30

```yaml
# Set the below to 1 to disable invites
# INVITE_DISABLED:
```

## Explanation 31

```yaml
# Maximum number of invite recipients an organization may target within 24 hours
# INVITE_RATE_LIMIT_PER_24_HOURS: 50
```

## Explanation 32

```yaml
# Workflows Webhook trigger: accept plain HTTP calls as well as HTTPS (set to 1 only on a fully
# private network; the Secret URL is a credential)
# DANGEROUSLY_ALLOW_WORKFLOW_PLAIN_HTTP:
```

## Explanation 33

```yaml
# Workflow HTTP request steps: allow internal/private addresses (set to 1 only if every workflow editor
# may read your internal services; Send test request shows the response body)
# DANGEROUSLY_ALLOW_WORKFLOW_INTERNAL_URLS:
```

## Explanation 34

```yaml
# Calls one enabled workflow's Webhook Secret URL may take per day (UTC), counted after the plan check
# WORKFLOW_WEBHOOK_DAILY_RUN_LIMIT: 10000
```

## Explanation 35

```yaml
# Webhook Secret URL calls per minute across one organization's workflows
# WORKFLOW_WEBHOOK_ORG_CALLS_PER_MINUTE: 300
```

## Explanation 36

```yaml
# Days after a workflow run finished that its content is cleared (the run record stays)
# WORKFLOW_RUN_DATA_RETENTION_DAYS: 90
```

## Explanation 37

```yaml
# Workflow runs one web process works on at once on the workflow-runs queue (1 to 50)
# WORKFLOW_RUN_WORKER_CONCURRENCY: 5
```

## Explanation 38

```yaml
# Workflow runs plus "Don't wait" HTTP requests one organization may have in progress at once (1 to 1000)
# WORKFLOW_RUN_ORG_CONCURRENCY: 5
```

## Explanation 39

```yaml
# Time limit of one workflow run in milliseconds, from its first start (10000 to 3600000)
# WORKFLOW_RUN_TIME_LIMIT_MS: 300000
```

## Explanation 40

```yaml
# How long a workflow HTTP request step waits for an answer per try, in milliseconds (1000 to 120000)
# WORKFLOW_HTTP_REQUEST_TIMEOUT_MS: 30000
```

## Explanation 41

```yaml
# Live app surveys the SDK's environment endpoint sends per workspace, newest first (1 to 150).
# Surveys a creative opens are sent on top of it. Only older SDKs read that endpoint: SDK Core reads
# up to 250 from the Targeting list and ignores this
# SDK_SURVEY_LIMIT: 30
```

## Explanation 42

```yaml
# Set the below if you want to ship JS & CSS files from a complete URL instead of the current domain
# ASSET_PREFIX_URL:
```

## Explanation 43

```yaml
# Set the below to your Unsplash API Key for their Survey Backgrounds
# UNSPLASH_ACCESS_KEY:
```

## Explanation 44

```yaml
# Set the below to your public domain (default is WEBAPP_URL)
# PUBLIC_URL:
```

## Explanation 45

```yaml
# The SENTRY_DSN is used for error tracking and performance monitoring with Sentry.
# SENTRY_DSN:
# It's used for authentication when uploading source maps to Sentry, to make errors more readable.
# SENTRY_AUTH_TOKEN:
# The SENTRY_ENVIRONMENT is used to identify the environment in Sentry.
# SENTRY_ENVIRONMENT:
```

## Explanation 47

```yaml
# Set S3 Storage configuration (required for the file upload in serverless environments)
# S3_ACCESS_KEY:
# S3_SECRET_KEY:
# S3_REGION:
# S3_BUCKET_NAME:
# Without S3_REGION, the AWS SDK falls back to AWS_REGION
# AWS_REGION:
```

## Explanation 48

```yaml
# Set a third party S3 compatible storage service endpoint like StorJ leave empty if you use Amazon S3
# S3_ENDPOINT_URL:
```

## Explanation 49

```yaml
# Force path style for S3 compatible storage (0 for disabled, 1 for enabled)
# S3_FORCE_PATH_STYLE: 0
```

## Explanation 51

```yaml
# Set the below from Cloudflare Turnstile if you want to enable turnstile in signups
# TURNSTILE_SITE_KEY:
# TURNSTILE_SECRET_KEY:
```

## Explanation 52

```yaml
# Set the below keys to enable recaptcha V3 for survey responses bot protection(only available in the Enterprise Edition)
# RECAPTCHA_SITE_KEY:
# RECAPTCHA_SECRET_KEY:
```

## Explanation 53

```yaml
# Set the below from GitHub if you want to enable GitHub OAuth
# GITHUB_ID:
# GITHUB_SECRET:
```

## Explanation 54

```yaml
# Set the below from Google if you want to enable Google OAuth
# GOOGLE_CLIENT_ID:
# GOOGLE_CLIENT_SECRET:
```

## Explanation 55

```yaml
# Set the below from Azure Active Directory Login if you want to enable Azure AD OAuth
# AZUREAD_CLIENT_ID:
# AZUREAD_CLIENT_SECRET:
# AZUREAD_TENANT_ID:
```

## Explanation 56

```yaml
# Set the below to OpenID Connect Provider if you want to enable OIDC
# OIDC_CLIENT_ID:
# OIDC_CLIENT_SECRET:
# OIDC_ISSUER:
# OIDC_DISPLAY_NAME:
# OIDC_SIGNING_ALGORITHM:
```

## Explanation 57

```yaml
# Set the below to SAML Provider if you want to enable SAML
# SAML_DATABASE_URL: "postgresql://<user>:<password>@postgres:5432/formbricks-saml?sslmode=disable"
```

## Explanation 59

```yaml
# Oauth credentials for Notion Integration
# NOTION_OAUTH_CLIENT_ID:
# NOTION_OAUTH_CLIENT_SECRET:
```

## Explanation 60

```yaml
# Oauth credentials for Google Sheet Integration
# GOOGLE_SHEETS_CLIENT_ID:
# GOOGLE_SHEETS_CLIENT_SECRET:
# GOOGLE_SHEETS_REDIRECT_URL:
```

## Explanation 61

```yaml
# Oauth credentials for Airtable Integration
# AIRTABLE_CLIENT_ID:
```

## Explanation 62

```yaml
# Oauth credentials for Slack Integration
# SLACK_CLIENT_ID:
# SLACK_CLIENT_SECRET:
```

## Explanation 64

```yaml
# Set the below to have your own Privacy Page URL on auth & link survey page
# PRIVACY_URL:
```

## Explanation 65

```yaml
# Set the below to have your own Terms Page URL on auth & link survey page
# TERMS_URL:
```

## Explanation 66

```yaml
# Set the below to have your own Imprint Page URL on auth & link survey page
# IMPRINT_URL:
```

## Explanation 67

```yaml
# Set the below to have your own Address on email footer
# IMPRINT_ADDRESS:
```

## Explanation 69

```yaml
# Set the below to 1 to disable Rate Limiting across Formbricks
# RATE_LIMITING_DISABLED: 1
```

## Explanation 70

```yaml
# Set the below to 1 to disable telemetry reporting (ignored when EE license is active)
# TELEMETRY_DISABLED: 1
```

## Explanation 71

```yaml
# Set the below to send OpenTelemetry data via OTLP to your collector
# OTEL_EXPORTER_OTLP_ENDPOINT: http://localhost:4318
# OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
# OTEL_SERVICE_NAME: formbricks
# OTEL_RESOURCE_ATTRIBUTES: deployment.environment=development
# Set the below to 1 to also export Pino logs via OTLP (needs OTEL_EXPORTER_OTLP_ENDPOINT)
# OTEL_LOGS_ENABLED: 1
# OTEL_TRACES_SAMPLER: parentbased_traceidratio
# OTEL_TRACES_SAMPLER_ARG: 1
# OTLP metric export interval in milliseconds; 15000 or lower if you alert on the AuthZed outbox
# OTEL_METRIC_EXPORT_INTERVAL: 60000
```

## Explanation 73

```yaml
# Set the below to 1 to enable audit logging (requires an Enterprise license that includes audit logs).
# AUDIT_LOG_ENABLED: 1
```

## Explanation 74

```yaml
# Set the below to get the ip address of the user from the request headers
# AUDIT_LOG_GET_USER_IP: 1
```

## Explanation 76

```yaml
# signup is disabled by default for self-hosted instances, users can only signup using an invite link, in order to allow signup from SSO(without invite), set the below to 1
# AUTH_SKIP_INVITE_FOR_SSO: 1
# Set the below to automatically assign new users to a specific team, insert an existing team id
# (Role Management is an Enterprise feature)
# AUTH_SSO_DEFAULT_TEAM_ID:
```

## Explanation 77

```yaml
# Set the below to automatically assign every new SSO user to one organization, without requiring
# an invite. Insert an existing organization id, or a valid CUID2 to have it created.
# AUTH_SSO_DEFAULT_ORGANIZATION_ROLE (owner, manager, member, billing) sets the role and defaults to
# manager; the sign-up that creates the organization is always owner. Only the instance's
# first-organization owner (the bootstrap administrator, else the earliest user) can create a missing
# organization, and without a multi-organization license only while the instance has no
# organization; any other user signs up without an organization.
# AUTH_SSO_DEFAULT_ORGANIZATION_ID:
# AUTH_SSO_DEFAULT_ORGANIZATION_ROLE:
```

## Explanation 78

```yaml
# Configure the minimum role for user management from UI(owner, manager, disabled)
# USER_MANAGEMENT_MINIMUM_ROLE: "manager"
```

## Explanation 79

```yaml
# Configure the maximum age for the session in seconds. Default is 86400 (24 hours)
# SESSION_MAX_AGE: 86400
```

## Explanation 80

```yaml
# Docker's 64 MB /dev/shm is too small for parallel query workers on large analytics charts
# ("could not resize shared memory segment").
```

## Explanation 81

```yaml
# Bundled bootstrap checks this after Compose interpolates each file. External mode removes this service.
```

## Explanation 82

```yaml
# Redis/Valkey service for caching, rate limiting, and audit logging
# The app depends on this service even when REDIS_URL points to an external instance.
# No host port is published: this instance is Better Auth's session/token store and is reached
# only over the internal compose network (REDIS_URL=redis://redis:6379). Publishing 6379 to the
# host would expose every live session token unauthenticated (and Docker's port rule bypasses
# host firewalls like ufw). Same treatment as the postgres service above.
```

## Explanation 83

```yaml
# Run Formbricks Prisma migrations before Hub writes tables to the shared database.
```

## Explanation 84

```yaml
# validate-env requires these when .env enables AuthZed, so the migration gets the app's defaults too.
```

## Explanation 85

```yaml
# Opt-in AuthZed health, schema, and relationship-repair commands. This profile never starts with
# the normal stack. Example: docker compose --profile authzed-ops run --rm authzed-ops health
```

## Explanation 88

```yaml
# Idempotently prepares a fresh authorization datastore without making Formbricks startup, health,
# readiness, or liveness depend on SpiceDB. Existing installations are gated by formbricks.sh and
# the explicit v6 migration acknowledgement before this release is started.
```

## Explanation 89

```yaml
# Run Hub DB migrations (goose + river) before the API starts. Uses same image; migrations are idempotent.
# Default tracks :latest so self-host updates (compose pull) advance Hub alongside the app image.
# Operators who want an immutable pin can set HUB_IMAGE_REF in docker/.env to either ":<tag>"
# (e.g. ":0.3.0") or "@sha256:<digest>". hub, hub-worker, and hub-migrate share the same value — no drift.
```

## Explanation 90

```yaml
# In the .env beside docker-compose.yml, set the SENTIMENT_*, EMOTIONS_*, TRANSLATION_* or EMBEDDING_*
# variables listed under x-hub-runtime-environment. Both hub and hub-worker read them. Leave providers unset unless
# their models and credentials are configured. Missing credentials can prevent both services from starting.
# Formbricks Hub API (ghcr.io/formbricks/hub). Set HUB_API_KEY. By default shares the Formbricks database; set HUB_DATABASE_URL to use a separate DB.
```

## Explanation 91

```yaml
# Hub worker processes every asynchronous Hub job, including webhooks and configured enrichments.
```

## Explanation 92

```yaml
# Optional AI taxonomy beta service. Enable with COMPOSE_PROFILES=taxonomy.
```

## Explanation 93

```yaml
# Optional bundled Qwen/vLLM OpenAI-compatible runtime. Enable with COMPOSE_PROFILES=qwen.
```

## Explanation 94

```yaml
# Cube semantic-layer API used by Formbricks analytics dashboards. The image (built from
# docker/cube-image) has no shell: its default command starts the server, and cube.js exits with
# "CUBEJS_API_SECRET is required to run Cube" when the secret is empty.
```

## Explanation 95

```yaml
# Cube sets it as each query's Postgres statement_timeout (Cube's default is 10 minutes).
```

## Explanation 96

```yaml
# Extra exact https client_id URLs (Client ID Metadata Documents) MCP clients may identify with,
# comma-separated. Claude, Claude Code, ChatGPT, VS Code, Cursor and Grok are built in. Each URL must
# be canonical (lowercase host, no default port, no dot segments) or the app will not start. Only add a document
# owned by the client's vendor. Set it in the .env next to docker-compose.yml or export it in the shell
# (with --env-file pointing elsewhere, set it there); empty means only the built-in ones.
```

## Explanation 97

```yaml
# Set to 0 when the server can't reach the vendors' metadata documents directly over https (it needs
# egress to claude.ai, chatgpt.com, vscode.dev, cursor.com and grok.com, and does not use HTTPS_PROXY).
# MCP clients then register through DCR instead; clients connected through a document reconnect. Set it in the .env next
# to docker-compose.yml or export it in the shell.
```
