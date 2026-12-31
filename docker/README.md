# Self Host Formbricks Production Instance

Follow this guide to get your Formbricks instance up and running with a Postgres DB and SSL certificate using a single script:

## Requirements

Before you proceed, make sure you have the following:

- A Debian 12/13 or Ubuntu server with SSH access, `curl`, and a user with `sudo` privileges.

- An A record set up to connect a custom domain to your instance. Formbricks will automatically create an SSL certificate for your domain using Let's Encrypt.

## Single Command Setup

Copy and paste the following command into your terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/formbricks/formbricks/stable/docker/formbricks.sh -o formbricks.sh && chmod +x formbricks.sh && ./formbricks.sh install
```

The script will prompt you for the following information:

1. **Legacy Docker packages**: If Docker is absent, choose whether to remove conflicting packages.

2. **Domain Name**: Enter the domain Traefik will use to route requests to Formbricks.

3. **HTTPS and Email Address**: Choose HTTPS and provide an email address for Let's Encrypt if enabled.

That's it! After running the command and providing the required information, visit the domain name you entered, and you should see the Formbricks home wizard!

## Formbricks Hub and Cube

The stack includes the [Formbricks Hub](https://github.com/formbricks/hub) API and worker
(`ghcr.io/formbricks/hub`) plus the bundled Cube service. Hub and Cube share the same database as Formbricks by
default, and all three services start as part of the baseline `docker compose up`.

- **Migrations**: A `formbricks-migrate` service runs Formbricks Prisma migrations before `hub-migrate` writes Hub tables to the shared database. `hub-migrate` then runs Hub's database migrations (goose + river) before the Hub API and `hub-worker` start. Both migration services run on every `docker compose up` and are idempotent. The worker consumes PostgreSQL-backed asynchronous jobs such as webhook delivery and configured enrichments.
- **Production with bundled PostgreSQL** (`docker/docker-compose.yml`): Set `POSTGRES_PASSWORD` to a unique random value and set
  non-empty `HUB_API_KEY`, `CUBEJS_API_SECRET`, `AUTHZED_TOKEN`, and `AUTHZED_DATABASE_PASSWORD` values in
  `.env` before starting the stack. Keep
  `POSTGRES_PASSWORD` unchanged after the database volume has been initialized. The installer also writes a
  URL-encoded companion for connection strings. Manual installs only need to set
  `POSTGRES_PASSWORD_URL_ENCODED` when the raw password contains URI-reserved characters; existing URL-safe
  passwords continue to work through the raw-value fallback. The `docker compose config >/dev/null` command
  validates Compose syntax and fails when `POSTGRES_PASSWORD` is missing; other missing secrets are reported by
  the service that needs them at startup. `HUB_API_URL` defaults to `http://hub:8080` and `CUBEJS_API_URL`
  defaults to `http://cube:4000` so the Formbricks app reaches Hub and Cube inside the Compose network. Cube JWT
  issuer/audience default to `formbricks-web` and `formbricks-cube`, and the bundled Cube service exposes only
  `meta,data` API scopes. The bundled single-replica Cube uses in-memory cache and queue storage and defaults
  `CUBEJS_EXTERNAL_DEFAULT` to `false`, so it does not require Cube Store. If you add external pre-aggregations,
  configure Cube Store before overriding `CUBEJS_EXTERNAL_DEFAULT=true`. Override `HUB_DATABASE_URL` and
  `CUBEJS_DB_*` only if Hub or Cube should use a separate database. The Hub image tracks `:latest` by default so
  `formbricks.sh update` advances Hub in lockstep with the app. `hub`, `hub-worker`, and `hub-migrate` always
  resolve to the same image. To pin to an immutable reference, set `HUB_IMAGE_REF` in `docker/.env` to either a
  tag (e.g. `:0.3.0`) or a digest (e.g. `@sha256:14db7b3d...`).
- **Optional Hub enrichment**: Set the `SENTIMENT_*`, `EMOTIONS_*`, `TRANSLATION_*` or `EMBEDDING_*` variables
  listed under `x-hub-runtime-environment` in [docker-compose.yml](docker-compose.yml). Put them in the
  `.env` beside that file. Compose passes them to both `hub` and `hub-worker`. Leave unused providers unset.
  A provider without its required credentials can prevent both services from starting.
- **Existing production installs**: Pulling new images does not replace an existing `docker-compose.yml`.
  Merge the release-matched Hub runtime anchor and `hub-worker` service when you can — the updater warns and
  continues when the worker is absent, and the next major release will require it. See the
  [migration guide](../docs/self-hosting/advanced/migration.mdx#hub-worker-for-docker). Also add
  `CUBEJS_EXTERNAL_DEFAULT: ${CUBEJS_EXTERNAL_DEFAULT:-false}` to the Cube service's `environment` block when
  upgrading a Compose file that predates that default. The bundled Cube image is now `ghcr.io/formbricks/cube`
  (built from [`cube-image/`](cube-image/README.md)), which has no shell, so replace the whole `cube` service
  rather than only its `image:`; see the
  [migration guide](../docs/self-hosting/advanced/migration.mdx#bundled-cube-image-action-required-for-some-deployments).
- **Development** (`docker-compose.dev.yml`): Hub uses a dedicated local `hub` database and `HUB_API_KEY` defaults to `dev-api-key`. The dev stack starts `hub` plus `hub-worker`; set `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, and any provider credentials in the repo root `.env` to enable Hub embeddings locally. See the [Hub embeddings environment reference](https://hub.formbricks.com/reference/environment-variables/#embeddings) for provider-specific values. Cube starts with the dev stack, `CUBEJS_API_URL` defaults to `http://localhost:4000`, and `pnpm dev:setup` generates `CUBEJS_API_SECRET` in the repo root `.env`. The Hub image is pinned to a semver tag (`hub`, `hub-worker`, and `hub-migrate` share the same value); override `HUB_IMAGE_TAG` in the repo root `.env` to test a specific Hub release.

## AuthZed / SpiceDB

For v5 to v6, use the [maintenance upgrade guide](../docs/self-hosting/advanced/v6-maintenance-upgrade.mdx).
The update command verifies an already-prepared graph; it does not migrate a live v5 installation online.

The production and development Compose stacks include one SpiceDB v1.58.0 service backed by a dedicated
`spicedb` database and login in the bundled PostgreSQL server. `authzed-db-bootstrap` creates or updates the
database credentials, `spicedb-migrate` applies datastore migrations, and only then does `spicedb` start. Both
one-shot services are idempotent.

For a pre-provisioned external PostgreSQL database, use the release-matched
`docker-compose.spicedb-external.yml` override and set `SPICEDB_DATASTORE_CONN_URI` to the database-scoped
connection URI. The override removes bootstrap, while SpiceDB still waits for its migration. Keep it active for
every Compose command; the [manual Docker guide](../docs/self-hosting/setup/docker.mdx#external-postgresql-for-spicedb)
covers TLS, privileges, installation, and upgrades. The one-click installer continues to use bundled PostgreSQL.

For bundled production Docker, generate `AUTHZED_TOKEN` and `AUTHZED_DATABASE_PASSWORD` with
`openssl rand -hex 32` and keep them in the mode-`0600` `.env` file. SpiceDB remains internal at
`spicedb:50051`; it is not published through Traefik. The one-click installer generates both values and
downloads `authzed-postgres-bootstrap.sh` automatically.

For repository development, `pnpm dev:setup` generates and preserves the same credentials and `pnpm db:up`
starts SpiceDB on `127.0.0.1:50051`. Run the isolated persistence test with:

```bash
pnpm authzed:smoke
```

Run the read-only application client health check with:

```bash
docker compose --profile authzed-ops run --rm authzed-ops health
```

The opt-in operations service uses the same release image and environment as Formbricks, but never starts during
normal `docker compose up`. The health command accepts an empty schema as healthy, prints exactly one JSON
result, and exits `0` only for a healthy connection. Disabled, invalid, authentication, permission, timeout,
overload, unavailable, and unexpected states exit `1` with a stable `authzed_*` code. It never prints the
token, schema, raw SDK error, or stack trace. It is intentionally not exposed through a browser or HTTP route,
and SpiceDB availability does not affect the normal Formbricks `/health` result. Restart Formbricks after
changing AuthZed configuration.

Check or explicitly apply the canonical Formbricks schema with:

```bash
docker compose --profile authzed-ops run --rm authzed-ops schema check

# Empty instances only
docker compose --profile authzed-ops run --rm authzed-ops schema apply

# Non-empty instances: use the remoteDigest returned by the immediately preceding check
docker compose --profile authzed-ops run --rm authzed-ops schema apply \
  --expected-current-digest sha256:<digest-from-check>

# Relationship audit (dry run)
docker compose --profile authzed-ops run --rm authzed-ops backfill

# Release-matched v6 readiness gate
docker compose --profile authzed-ops run --rm authzed-ops upgrade prepare
docker compose --profile authzed-ops run --rm authzed-ops upgrade check
```

The first apply to an empty SpiceDB needs no additional argument. Replacing a non-empty schema requires
`--expected-current-digest sha256:<digest-from-check>`. The command verifies the write by reading and comparing
the schema again. Fresh installs run the idempotent `authzed-initialize` service independently; Formbricks
startup and `/health` do not depend on it. Existing upgrades require the explicit preparation and read-only gate. See
the [public operations guide](../docs/self-hosting/configuration/authzed-operations.mdx) for the JSON contract, exit
codes, backup requirements, repair, and rollback rules. Repository development retains the equivalent
`pnpm authzed:*` commands.

`AUTHZED_ENABLED` and `AUTHZED_INSECURE` accept `true`, `false`, `1`, and `0`. Unset means disabled and secure
TLS, respectively. `AUTHZED_ENDPOINT` is a bare `host:port` (including bracketed IPv6) with no scheme or path;
`AUTHZED_CONSISTENCY` accepts both client values, but released v6 Compose deployments require and default to
`fully_consistent`.

To use the optional authenticated grpcui browser in development:

```bash
docker compose -f docker-compose.dev.yml --profile authzed-ui up -d authzed-ui
```

Open `http://127.0.0.1:50052`. The browser UI and gRPC port are development-only.

Existing one-click installations keep their customized Compose file during `formbricks.sh update`. Merge all
release-matched AuthZed services and the two generated secrets manually, pass `upgrade prepare` and `upgrade
check`, and only then set `FORMBRICKS_AUTHZED_V6_MIGRATION_ACKNOWLEDGED=true`. Back up both databases first and
never use `docker compose down -v` during migration or rollback.

The bundled PostgreSQL service keeps `track_commit_timestamp` at its default `off` value. SpiceDB therefore
logs that its Watch API is disabled; schema, relationship, and permission-check APIs are unaffected. A future
consumer of the Watch API must explicitly enable that PostgreSQL setting and account for the required restart.

## Smart Functionality AI with Qwen/vLLM

The Docker stack can optionally run Qwen through vLLM as an OpenAI-compatible `/v1` endpoint. Baseline installs are unchanged: `docker compose up -d` does not start the vLLM service and Formbricks can still run without AI.

The vLLM service requires a GPU-capable Docker host with the NVIDIA Container Toolkit installed. It stores downloaded model files in the `qwen-model-cache` Docker volume and binds the OpenAI-compatible endpoint to `127.0.0.1:8000` by default for local checks.

Check the [NVIDIA driver and Compose command](../docs/self-hosting/upgrade/versions/vllm.mdx) before
starting the service. Leave `QWEN_VLLM_IMAGE` unset to follow the Compose default.

To use the bundled Qwen/vLLM service, add these values to `.env`:

```bash
COMPOSE_PROFILES=qwen
AI_PROVIDER=openai-compatible
AI_MODEL=qwen3-14b-awq
AI_OPENAI_COMPATIBLE_BASE_URL=http://vllm:8000/v1
AI_OPENAI_COMPATIBLE_PROVIDER_NAME=vllm
AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS=1
```

Then start the stack after updating `.env`:

```bash
docker compose up -d
docker compose ps
docker compose logs vllm formbricks
curl -fsS "http://127.0.0.1:${QWEN_VLLM_PORT:-8000}/health"
```

If you set `QWEN_VLLM_PORT` only in `.env`, replace the port in the health check with that value or export it
in your shell first.

Use these optional
overrides when needed:

```bash
QWEN_MODEL_ID=Qwen/Qwen3-14B-AWQ
QWEN_SERVED_MODEL_NAME=qwen3-14b-awq
QWEN_MAX_MODEL_LEN=8192
QWEN_MAX_NUM_SEQS=8
QWEN_GPU_MEMORY_UTILIZATION=0.9
QWEN_VLLM_PORT=8000
```

If you run your own Qwen/vLLM service, do not enable the `qwen` profile. Set `AI_PROVIDER=openai-compatible`, `AI_MODEL`, and `AI_OPENAI_COMPATIBLE_BASE_URL` to your endpoint instead.

## AI Taxonomy Beta

The standalone AI taxonomy service is included as an opt-in Docker Compose profile. Baseline installs are unchanged: `docker compose up -d` starts Formbricks, Hub, and Cube, but not taxonomy.

To enable taxonomy in Docker Compose, add the required values to `.env`:

```bash
# Use COMPOSE_PROFILES=taxonomy when taxonomy points at your own LLM endpoint.
# Use COMPOSE_PROFILES=qwen,taxonomy when taxonomy should share the bundled Qwen/vLLM service.
COMPOSE_PROFILES=qwen,taxonomy
TAXONOMY_SERVICE_URL=http://taxonomy:8000
TAXONOMY_SERVICE_TOKEN=<random-strong-secret>
HUB_INTERNAL_API_TOKEN=<random-strong-secret>
TAXONOMY_IMAGE_REF=:v0.1.0
TAXONOMY_LLM_PROVIDER=openai-compatible
TAXONOMY_LLM_MODEL=qwen3-14b-awq
TAXONOMY_LLM_BASE_URL=http://vllm:8000/v1
TAXONOMY_LLM_API_KEY=<api-key-or-dummy-value>
```

Replace `:v0.1.0` with the current released `ghcr.io/formbricks/taxonomy` image tag for your Formbricks version. Production installs should pin a release tag instead of relying on `:latest`.

If you run your own OpenAI-compatible endpoint, keep only the `taxonomy` profile and point `TAXONOMY_LLM_BASE_URL` at that `/v1` endpoint. The selected model must reliably return strict JSON because taxonomy generation validates an exact 5-level tree.

Secret wiring is server-side only: Hub receives `TAXONOMY_SERVICE_URL`, `TAXONOMY_SERVICE_TOKEN`, and `HUB_INTERNAL_API_TOKEN`; taxonomy receives `TAXONOMY_SERVICE_TOKEN`, `HUB_INTERNAL_API_URL`, `HUB_INTERNAL_API_TOKEN`, and the LLM settings. Formbricks Web continues to call Hub with `HUB_API_KEY` and never receives taxonomy service credentials.

To use Amazon Bedrock instead of an OpenAI-compatible endpoint, set:

```bash
TAXONOMY_LLM_PROVIDER=bedrock
TAXONOMY_LLM_MODEL=eu.anthropic.claude-sonnet-4-5-20250929-v1:0
AWS_REGION=eu-north-1
AWS_BEARER_TOKEN_BEDROCK=<bedrock-api-key>
```

To use Gemini on Vertex AI instead, set:

```bash
TAXONOMY_LLM_PROVIDER=vertex-gemini
TAXONOMY_LLM_MODEL=gemini-2.5-flash
TAXONOMY_VERTEX_PROJECT=<google-cloud-project>
TAXONOMY_VERTEX_LOCATION=<vertex-location>
TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON=<service-account-json>
```

Then start the stack after updating `.env`:

```bash
docker compose up -d
docker compose ps
docker compose logs taxonomy hub
```

If you enabled the bundled Qwen profile, also check `docker compose logs vllm`.

Run the authenticated preflight after startup to verify Hub internal auth and LLM reachability:

```bash
docker compose --profile taxonomy exec -T taxonomy python -c 'import os, urllib.request; req = urllib.request.Request("http://127.0.0.1:8000/v1/preflight", headers={"Authorization": "Bearer " + os.environ["TAXONOMY_SERVICE_TOKEN"]}); print(urllib.request.urlopen(req, timeout=10).read().decode())'
```

The taxonomy service remains internal to the compose network by default. `TAXONOMY_MAX_RECORDS` defaults to `10000`; change it only after sizing CPU, memory, and LLM capacity.

For local unreleased taxonomy testing, build the taxonomy image as `ghcr.io/formbricks/taxonomy:local`, set `TAXONOMY_IMAGE_REF=:local` and `COMPOSE_PROFILES=taxonomy` in `.env`, and start the stack.

The one-click installer does not prompt for taxonomy settings. One-click users can enable the beta later by editing `./formbricks/.env`, adding the variables above, and restarting with `docker compose up -d`.

In development, Hub is exposed locally on port **8080** and Cube on **4000** (with the Cube playground on **4001**). In production Docker Compose, both stay internal to the compose network at `http://hub:8080` and `http://cube:4000`.

The one-click Traefik installer exposes Hub-backed FeedbackRecords on the Formbricks origin at
`/api/v3/feedbackRecords` and `/v1/feedback-records`. Traefik uses Formbricks gateway auth, rewrites the v3
path to Hub's `/v1/feedback-records`, injects `Authorization: Bearer ${HUB_API_KEY}` for Hub, and strips client
API key/cookie headers before the Hub hop.

The local development server exposes the same routes at `http://localhost:3000`. With `HUB_API_URL` and
`HUB_API_KEY` configured as shown in `.env.example`, the Next.js app applies the same Formbricks gateway
authorization, rewrites `/api/v3/feedbackRecords` to Hub's `/v1/feedback-records`, replaces client credentials
with the Hub API key, and proxies the request to the Hub service running on port **8080**. This app-level proxy
is development-only; production deployments continue to use Traefik or Envoy for FeedbackRecords routing.
