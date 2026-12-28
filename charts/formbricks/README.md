# formbricks

![Version: 6.3.1](https://img.shields.io/badge/Version-6.3.1-informational?style=flat-square) ![Type: application](https://img.shields.io/badge/Type-application-informational?style=flat-square) ![AppVersion: 6.3.1](https://img.shields.io/badge/AppVersion-6.3.1-informational?style=flat-square)

A Helm chart for Formbricks with PostgreSQL, Valkey

**Homepage:** <https://formbricks.com/docs/self-hosting/setup/kubernetes>

The version badges describe the latest published OCI chart. The source `Chart.yaml` keeps the development chart
version at `0.0.0-dev`; the release workflow stamps the requested chart version into the packaged artifact.

## Maintainers

| Name       | Email                 | Url |
| ---------- | --------------------- | --- |
| Formbricks | <info@formbricks.com> |     |

## Requirements

| Repository                                      | Name         | Version |
| ----------------------------------------------- | ------------ | ------- |
| oci://registry-1.docker.io/bitnamicharts        | postgresql   | 16.4.16 |
| oci://docker.io/envoyproxy                      | gateway-helm | v1.8.4  |
| oci://ghcr.io/valkey-io/valkey-helm             | envoyRedis   | 1.1.1   |
| https://vllm-project.github.io/production-stack | vllm-stack   | 0.1.11  |

## Envoy CRD ownership

The Envoy dependency is pinned to **v1.8.4** and bundles Gateway API **v1.5.1 Experimental** CRDs.
`envoy.crds.enabled=false` disables **both** Gateway API and Envoy Gateway CRDs, including the bundled
Gateway API safe-upgrade admission resources. It does not disable the controller or Formbricks Gateway,
routes, and policies. A platform that supplies only Gateway API must also provision the matching Envoy
Gateway CRDs. The optional safe-upgrade policy remains disabled by default because it applies cluster-wide.

| Owner of Gateway API CRDs | Owner of Envoy CRDs | Envoy controller | Tested values example |
| --- | --- | --- | --- |
| Formbricks | Formbricks | Formbricks | [Bundled](examples/envoy/bundled.yaml) |
| Platform | Separate Envoy CRD installation | Formbricks | [Platform Gateway API](examples/envoy/platform-gateway-api.yaml) |
| Separate platform installation | Separate platform installation | Formbricks | [External CRDs](examples/envoy/external-crds.yaml) |
| Platform | Platform | Shared platform controller | [Shared controller](examples/envoy/shared-controller.yaml) |

All examples enable Formbricks rate-limit policies. Bundled-controller examples use a dedicated external
Redis/Valkey backend; `envoyRedis.enabled=true` installs a bundled Valkey instead. Replace
`redis.example.internal:6379` with your backend, cap its memory with `maxmemory` and set
`maxmemory-policy allkeys-lru`, so a full store keeps counting. A shared controller
must supply a compatible Redis backend itself. Configure the public ingress or load balancer to send traffic
to the Envoy proxy before exposing the app. The shared controller's `controllerName` must own the named
GatewayClass. If the class needs proxy settings, point
its `parametersRef` at a platform-owned `EnvoyProxy` so it survives a Formbricks uninstall.
On a controller handoff, the proxy Service may move into the shared controller's namespace. Point the
public ingress at the Gateway's current proxy address and verify a request before retiring the old proxy.

### Provision externally owned CRDs

When the platform already owns compatible Gateway API v1.5.1 Standard or Experimental CRDs, install **only**
the Envoy CRDs from the matching v1.8.4 chart. When the platform owns both sets outside the Formbricks
release, use the same chart with `crds.gatewayAPI.enabled=true`,
`crds.gatewayAPI.channel=standard`, and `crds.envoyGateway.enabled=true` for a fresh cluster. During a
handoff from bundled Experimental CRDs, keep `crds.gatewayAPI.channel=experimental` until clients using
Experimental-only served versions, such as `TLSRoute` v1alpha2, have migrated. The v1.5.1 Standard bundle
does not serve those versions. Do not apply the both-sets variant over provider-managed Gateway API CRDs;
the Envoy-only command below is appropriate there.

```bash
crd_dir="$(mktemp -d)"
helm pull oci://docker.io/envoyproxy/gateway-crds-helm \
  --version v1.8.4 --untar --untardir "$crd_dir"
helm template envoy-crds "$crd_dir/gateway-crds-helm" \
  --set crds.gatewayAPI.enabled=false \
  --set crds.envoyGateway.enabled=true \
  | kubectl --context my-cluster apply --server-side -f -
rm -rf "$crd_dir"
```

If a platform manages Gateway API directly, it must provide v1.5.1 CRDs with the APIs Envoy v1.8.4
requires, including `BackendTLSPolicy` and `ListenerSet`. From a checkout at the immutable source commit
used to publish your chart, run the optional
read-only check **after** provisioning external CRDs and **before** installing or upgrading Formbricks:

```bash
bash charts/formbricks/scripts/preflight-envoy-crds.sh --context my-cluster
```

The script reads CRDs only, checks the Envoy CRD schemas against the published v1.8.4 bundle, and rejects
missing or unverified prerequisites. Envoy CRDs have no release annotation; their owner must pin the CRD
package to v1.8.4. It is never a Helm hook; offline `helm template` and GitOps rendering stay independent of
cluster access. Replace `my-cluster` with the target kubectl context and use the corresponding example file
with `helm install` or `helm upgrade` after it passes.

### Install and upgrade order

With bundled ownership, Helm installs the Formbricks-owned CRDs during the initial chart installation.
For externally owned CRDs, use this order:

1. Have the CRD owner apply the compatible Gateway API bundle and Envoy CRDs. Wait until every CRD is
   `Established`, then run the preflight.
2. Install or upgrade the Formbricks release with the matching values example, then verify GatewayClass,
   Gateway, route, and policy status and actual traffic through Envoy.
3. On later Envoy version changes, upgrade CRDs through their existing owner **before** the controller and
   Formbricks release. [Helm does not upgrade or delete CRDs](https://helm.sh/docs/chart_best_practices/custom_resource_definitions/)
   stored in a chart's `crds/` directory.

For **Argo CD**, keep externally owned CRDs in a separate platform Application, wait for them to be
`Established`, and run preflight before syncing Formbricks. Sync waves within one Application do not
establish readiness across independent Applications. Set `envoy.crds.enabled=false` in the Formbricks values. Do not use global Helm
`skipCrds` merely to skip Envoy: it also omits the bundled SpiceDB operator CRD when that operator is enabled.

For **Flux**, put the external CRDs in a separate Kustomization or release, wait for `Established`, run
preflight, then reconcile Formbricks after the CRD owner's Ready condition. Use `envoy.crds.enabled=false`.
Likewise, `spec.install.crds: Skip` and
`spec.upgrade.crds: Skip` apply to **all** chart CRDs, including SpiceDB. Set them only when every required CRD
is separately managed. Wait for the CRD owner to finish an upgrade before reconciling the dependent
`HelmRelease`.

The chart leaves both `ingress.enabled` and `envoy.enabled` disabled because edge choices are
cluster-specific. Do not expose Formbricks v5 directly with those defaults: use Envoy or equivalent edge
rate limiting for the documented route coverage. The default `autoscaling.minReplicas: 1` and
`pdb.minAvailable: 1` can block voluntary node drains; use at least two app replicas for availability or
change the PDB for an intentional single-replica deployment.

## SpiceDB authorization

Formbricks v6 uses SpiceDB, maintained by AuthZed, with `fully_consistent` authorization. The bundled SpiceDB
operator is enabled by default.

### Breaking changes from v5

| Setting                    | v5 default | v6 default | Existing shared-operator clusters                                              |
| -------------------------- | ---------- | ---------- | ------------------------------------------------------------------------------- |
| `authzed.operator.install` | `false`    | `true`     | Set `authzed.operator.install=false` before upgrading to avoid duplicate reconcilers. |

Existing PVC-backed installations that change `postgresql.auth.username` or `postgresql.auth.database` must
provision the target role and database and migrate existing Formbricks data before upgrading. See the detailed
warning below.

For a cluster where a compatible operator already watches the Formbricks namespace:

```yaml
authzed:
  operator:
    install: false
```

The default installs the pinned SpiceDB operator, creates a two-replica `SpiceDBCluster`, and creates a dedicated
`spicedb` database and role in the bundled PostgreSQL server. During normal Helm installs and upgrades, the
chart reuses generated credentials from the existing cluster Secret. Renderers without live Secret access,
including offline `helm template` and Argo CD manifest generation, must provide persistent credentials through
`authzed.auth.existingSecret` and `authzed.datastore.existingSecret`; otherwise generated values are not stable
between renders. The operator runs datastore migrations before rolling out SpiceDB.

The bundled PostgreSQL dependency uses the following resource baseline, which was validated while PostgreSQL
also served SpiceDB:

```yaml
postgresql:
  primary:
    resources:
      requests:
        cpu: 250m
        memory: 512Mi
      limits:
        cpu: "1"
        memory: 1Gi
```

Helm cannot condition values passed to the PostgreSQL dependency on a sibling value, so the safe database
baseline remains in effect. Override `authzed.cluster.resources` and `postgresql.primary.resources` to match the
expected authorization traffic and the other workloads using the bundled database.

The generated Formbricks `DATABASE_URL` and installation notes follow the bundled PostgreSQL dependency's
effective service name, service port, username, and database. This includes username, database, and
service-port overrides supplied through the dependency's `global.postgresql` values. The SpiceDB datastore URI
and database bootstrap follow the same service name and port while continuing to provision and use the dedicated
`spicedb` role and database. The bundled Cube follows them too, with its password read from the same Secret and
key as the PostgreSQL server's.

> [!WARNING]
> PostgreSQL initializes users and databases only when the data directory is empty. Before applying connection
> overrides to an existing PVC-backed installation, create the target user and database and migrate the
> existing Formbricks data. Otherwise, the corrected consumers will point at credentials or data that do not yet
> exist.

Install only one operator per Kubernetes cluster. When a platform-managed operator already watches the Formbricks
namespace, keep `authzed.operator.install=false`; the Formbricks release still owns its `SpiceDBCluster`.
Kubernetes does not upgrade CRDs during a normal Helm upgrade. When changing the bundled operator version, apply
the matching `charts/spicedb-operator/crds/authzed.com_spicedbclusters.yaml` before upgrading the release.

For managed PostgreSQL, create a dedicated database and login outside Helm and expose these keys in a Kubernetes
Secret:

```yaml
stringData:
  datastore_uri: postgresql://spicedb:<password>@postgres.example:5432/spicedb?sslmode=require
  preshared_key: <strong-random-token>
```

Alternatively, the chart can create the dedicated database and login with a short-lived bootstrap Job. Put a
PostgreSQL administrator URL in a separate Secret and enable the external bootstrap:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: formbricks-postgresql-admin
stringData:
  DATABASE_URL: postgresql://postgres:<admin-password>@postgres.example:5432/postgres?sslmode=require
```

```yaml
authzed:
  externalPostgresqlBootstrap:
    enabled: true
    adminSecretName: formbricks-postgresql-admin
```

The administrator URL must explicitly set `sslmode=require`, `sslmode=verify-ca`, or `sslmode=verify-full`.
The bootstrap Job validates the TLS mode without logging the URL and passes the URL through unchanged, so other
connection parameters and certificate settings are preserved.

### Which role the bundled bootstrap connects as

With every `authzed.bundledPostgresqlBootstrap.admin*` value empty (the default), the Job connects as
`postgresql.auth.username` on `postgresql.auth.database`, with the password the PostgreSQL server reads
(`postgresql.auth.existingSecret` / `secretKeys.userPasswordKey`). The bundled `pgvector/pgvector` image is the
official PostgreSQL image, not Bitnami's: it makes that user a superuser and creates no `postgres` role, and it
ignores the Bitnami-only admin password that `postgresql.auth.enablePostgresUser` passes. If a Bitnami image
initialised the data directory instead, the application user is not a superuser; the Job then detects that and
connects as the `postgres` superuser with the admin password. A role without a fallback that cannot log in or
lacks `CREATEROLE` and `CREATEDB` stops the Job before any SQL runs, and its log names the values to set.

Setting any `admin*` value selects an explicit administrator. The values you leave empty keep the previous
defaults: `postgres` on the `postgres` database with the bundled admin password. A values file that still sets
`adminUsername: postgres` with the bundled admin password keeps connecting as `postgres` first and falls back to
the application user when that role does not exist.

To use another role that holds `CREATEROLE` and `CREATEDB`, for example on an existing server:

```yaml
authzed:
  bundledPostgresqlBootstrap:
    adminUsername: fbadmin
    adminDatabase: formbricks # the maintenance database to attach to
    adminPasswordSecretName: existing-pg-admin
    adminPasswordKey: password
```

`adminPasswordSecretName` is required whenever `adminUsername` is not the bundled superuser, and
`adminPasswordKey` whenever that Secret is configured explicitly. **Both are enforced when the chart renders**,
so a missing one fails `helm template`/`upgrade` with a named value rather than producing a Job. That is the
point of the guards: without them the first would silently fall back to the bundled admin password and the
second would look up the subchart's key name inside your own Secret — neither of which surfaces until the Pod
is created in the cluster.

`CREATEROLE` and `CREATEDB` cover the normal case, in which this administrator also creates the `spicedb` role.
`CREATE DATABASE ... OWNER spicedb` additionally requires being able to `SET ROLE` to that owner, so the Job
grants itself the `spicedb` role first; from PostgreSQL 16 that is only possible for a role it holds
`ADMIN OPTION` on, which creating the role confers. A `spicedb` role that already exists and was created by
someone else is therefore the one case the Job cannot adopt on PostgreSQL 16+ — grant it explicitly
(`GRANT spicedb TO fbadmin WITH ADMIN OPTION`) or run the bootstrap once as a superuser. PostgreSQL 15 and
older are unaffected.

Re-running is safe but not inert: the role and the database are created only when absent, while the `spicedb`
role's password is reconciled to the chart's Secret on **every** run. If you rotate that password outside Helm,
update the Secret too, or the next upgrade will set it back.
`authzed.bundledPostgresqlBootstrap.enabled=false` remains available for operators who provision both by hand.

Then reference it from the release:

```yaml
authzed:
  enabled: true
  mode: selfHosted
  auth:
    existingSecret: formbricks-authzed
  datastore:
    existingSecret: formbricks-authzed
```

To connect to an AuthZed-managed or otherwise external endpoint, use TLS, provide the endpoint without a URL
scheme, and reference a Secret containing `preshared_key`:

```yaml
authzed:
  enabled: true
  mode: external
  operator:
    install: false
  endpoint: grpc.authzed.com:443
  insecure: false
  auth:
    existingSecret: formbricks-authzed
```

`authzed.insecure` defaults to `false` in external mode. Set it to `true` only for a trusted plaintext gRPC
endpoint; plaintext transport sends the preshared token without TLS protection. The chart injects `AUTHZED_ENABLED`,
`AUTHZED_ENDPOINT`, `AUTHZED_TOKEN`, `AUTHZED_SYSTEM_KEY`, `AUTHZED_INSECURE`, and `AUTHZED_CONSISTENCY` into
the Formbricks app. v6 authorization checks fail closed; general
Formbricks readiness remains independent from transient SpiceDB availability.

Fresh installs run a release-matched post-install initialization Job that applies the canonical schema and verifies
the empty or reconciled graph. An acknowledged existing release runs only the read-only `upgrade check` as a
pre-upgrade hook; it does not run schema application or backfill. Unacknowledged upgrades are rejected before
rendering. Before the first v6 upgrade, follow the [maintenance upgrade guide](../../docs/self-hosting/advanced/v6-maintenance-upgrade.mdx):
stop all writers/controllers, take recoverable backups, and run `formbricks-authzed-prepare --backup-confirmed --writers-stopped`
in a temporary Job using the exact target image and database/AuthZed bindings. Do not execute preparation through
the old application pod. Deploy the target chart only after that Job succeeds.

An empty schema needs no digest. A non-empty mismatched schema must first be reviewed using `schema check`
from the target image, then prepared with `--expected-current-digest sha256:<digest-from-check>`. Once verification exits `0`, set
`authzed.migrationAcknowledged=true` in the v6 upgrade values. The chart refuses an unacknowledged upgrade,
`authzed.enabled=false`, or consistency other than `fully_consistent`. Back up the current schema and affected
relationships before replacement; see the repository `authzed/README.md` for exit codes and rollback rules.
Later v6 releases with an unchanged canonical schema retain the read-only gate. A schema-changing release needs
explicit preparation during maintenance; see [later v6 upgrades](../../docs/self-hosting/advanced/v6-maintenance-upgrade.mdx#later-v6-upgrades).
The public [SpiceDB operations guide](../../docs/self-hosting/configuration/authzed-operations.mdx) covers backups,
restoration, schema lifecycle, relationship repair, and monitoring.

Cloud operators that run the same guarded schema, outbox drain, reconciliation, and audit sequence outside Helm
may set `authzed.initialization.enabled=false` together with `authzed.migrationAcknowledged=true`. This suppresses
the initialization hook so a GitOps sync cannot mutate the authorization graph outside the controlled cutover
window. The acknowledgement must be set only after the external preparation succeeds. Fresh self-hosted installs
should keep the default initialization Job enabled.

The AuthZed initialization / upgrade-check hook defaults to `runAsNonRoot: true` and UID `1001`, matching
the official image's `nextjs` user. An explicit `deployment.securityContext.runAsUser` is inherited instead;
`authzed.initialization.securityContext.runAsUser` takes precedence over both. Custom images with a different
UID must configure one of those overrides. The hook does not inherit the web container's
`deployment.containerSecurityContext` or change the database migration Job's security settings.

Use `authzed.initialization.securityContext` for hook-only container overrides. Unspecified fields retain
the hook defaults: read-only root filesystem, non-root enforcement, no privilege escalation, and all
capabilities dropped. For example, for a custom image built to run as UID `2000`:

```yaml
authzed:
  initialization:
    securityContext:
      runAsUser: 2000
```

## Cube

Cube is part of the baseline Formbricks v5 stack and is deployed by this chart by default
(`cube.enabled: true`).

- The bundled image is `ghcr.io/formbricks/cube`: the Cube API server and its Postgres driver on a
  distroless Node runtime, with no shell, Python or Cube Store (built from
  [`docker/cube-image`](https://github.com/formbricks/formbricks/tree/main/docker/cube-image)). Pointing
  `cube.image.repository` and `cube.image.tag` back at an upstream `cubejs/cube` release is supported; set
  both together, since a tag on its own is resolved against `ghcr.io/formbricks/cube`.
- For the chart-managed Cube, the chart renders `deployment.env.CUBEJS_API_URL` automatically as
  `http://formbricks-cube:4000` when using the default release name.
- For an external Cube, set `cube.enabled: false` and point `deployment.env.CUBEJS_API_URL` at your
  endpoint.
- Cube listens on `cube.port`; the chart renders this as an explicit `PORT` env var so values from shared
  app secrets cannot override the listener port.
- The generated app secret supplies `CUBEJS_API_SECRET` by default. If you disable generated secrets,
  provide it through your existing secret management flow.
- With the bundled PostgreSQL, the chart connects Cube to it: `CUBEJS_DB_HOST`, `CUBEJS_DB_PORT`,
  `CUBEJS_DB_NAME` and `CUBEJS_DB_USER` follow the `postgresql` values, and `CUBEJS_DB_PASS` references the
  Secret and key the server reads its password from. A variable set in `cube.env` replaces that default. Setting
  `CUBEJS_DB_HOST`, `CUBEJS_DB_USER` or `CUBEJS_DB_PASS` there drops both bundled credentials, so the bundled
  password is never paired with a user or host you chose. Kubernetes gives `env` precedence over `envFrom`, so
  override these in `cube.env` (a `valueFrom` map is accepted), not through `cube.envFrom`.
- With an external database (`postgresql.enabled: false`), the chart renders no Cube connection. Set
  `CUBEJS_DB_HOST`, `CUBEJS_DB_PORT`, `CUBEJS_DB_NAME`, `CUBEJS_DB_USER` and `CUBEJS_DB_PASS` (and
  `CUBEJS_DB_SSL: "true"` for TLS) in `cube.env` or `cube.envFrom`. Cube's Postgres driver has no URL variable,
  so `DATABASE_URL` cannot be reused.
- The bundled single-replica Cube has no external pre-aggregations and defaults
  `cube.env.CUBEJS_EXTERNAL_DEFAULT` to `false`, so it does not require Cube Store. If you add external
  pre-aggregations, configure Cube Store before overriding this value to `true`.
- Keep `cube.replicas=1` while `cube.env.CUBEJS_CACHE_AND_QUEUE_DRIVER` is `memory`. Configure Cube Store
  and switch cache and queue storage away from memory before running multiple Cube replicas.
- Keep Hub enabled. Cube should point at the same feedback records database that Hub writes to, unless you intentionally split that storage.

### Cube container security context

`cube.containerSecurityContext` defaults to a read-only root filesystem, `runAsNonRoot`, `runAsUser: 1000`, no
privilege escalation, all capabilities dropped, and the `RuntimeDefault` seccomp profile. Without Cube Store (the chart's in-memory cache and queue
driver), Cube writes nothing to its own filesystem, so the chart mounts no writable volumes. This holds for the
bundled image and for upstream `cubejs/cube` releases.

Upgrading from a chart where the Cube root filesystem was writable:

- `CUBEJS_DEV_MODE=true` on an upstream `cubejs/cube` image starts an embedded Cube Store that writes under
  `/cube/conf/.cubestore`, so the pod never becomes ready. Leave dev mode off in production, or set
  `cube.containerSecurityContext.readOnlyRootFilesystem: false`.
- A custom image or configuration that writes files needs `readOnlyRootFilesystem: false`. A volume you add to
  the Cube pod yourself, for example through a post-renderer, stays writable: the setting covers only the
  image's own filesystem.
- Your `cube.containerSecurityContext` values are merged over these defaults, so a partial override picks up
  the new fields. Set a field explicitly to keep its old behaviour.

## Hub worker and self-hosted embeddings

The chart deploys Hub API and, by default, a `hub-worker` deployment. Hub API is insert-only for River jobs; webhook dispatch and embedding jobs are processed by `hub-worker`.
When `hub.worker.waitForApi.enabled` is enabled (the default), the worker waits for Hub API health
before it starts. Each health request and the delay between failed checks are bounded to five
seconds; `hub.worker.waitForApi.maxAttempts` limits the failed checks before the init container
exits. Setting `hub.worker.waitForApi.enabled=false` omits the health gate, so the worker starts
without waiting for Hub API health.

When the Formbricks migration job is enabled, Hub waits for the `formbricks-migration` Job to complete before its own goose/river init migrations run. This keeps fresh shared-database installs from creating Hub tables before Prisma has initialized the Formbricks schema.
If the Job has already been cleaned up, Hub only continues after all expected Prisma and data migration success markers are present in the database.

Before migrations start, the migration Job waits for the effective PostgreSQL endpoint to accept TCP connections. `MIGRATE_DATABASE_URL` takes precedence over `DATABASE_URL`, matching the migration runner. Configure the timeout and retry interval under `migration.waitForDatabase`, or disable the readiness check for deployments that provide their own gate.

When deployed with Argo CD, chart-managed Secrets, ExternalSecrets, and bundled PostgreSQL render in sync wave `-2`, and the Formbricks and Hub migration hooks run in sync wave `-1`. This lets app and Hub secrets exist and PostgreSQL become healthy before migration jobs start.

Embeddings are disabled by default. Set `hub.embeddings.enabled=true` to configure Hub API and Hub
worker for an OpenAI-compatible endpoint. The chart deploys an internal Hugging Face Text Embeddings
Inference (TEI) service by default:

```yaml
hub:
  worker:
    enabled: true

  embeddings:
    enabled: true
    model: Alibaba-NLP/gte-multilingual-base
    servedModelName: Alibaba-NLP/gte-multilingual-base
```

The default TEI image (`ghcr.io/huggingface/text-embeddings-inference:cpu-1.10`) renders with the
digest the chart was tested with, so nodes cannot drift onto a rebuilt tag under `IfNotPresent`. Any other
`hub.embeddings.image.repository` or `tag`, including a mirror of the same image, renders as given with no
digest. To pin it, set `hub.embeddings.image.digest` to its `sha256:` digest; the chart renders
`repository:tag@digest`. Don't put a digest in `tag` as well.

The generated Hub embedding configuration is:

- `EMBEDDING_PROVIDER=openai`
- `EMBEDDING_MODEL=<hub.embeddings.servedModelName or hub.embeddings.model>`
- `EMBEDDING_BASE_URL=http://<release>-hub-embeddings:8080/v1`
- `EMBEDDING_PROVIDER_API_KEY` from a dedicated embeddings Secret

To use an externally managed runtime without deploying the bundled TEI workloads, set
`deployRuntime=false`, provide the external URLs, and reference a Secret containing the matching API
key:

```yaml
hub:
  embeddings:
    enabled: true
    deployRuntime: false
    baseUrl: https://embeddings.example.com/v1
    auth:
      existingSecret: formbricks-embeddings
    background:
      enabled: true
      baseUrl: https://embeddings-worker.example.com/v1
```

When the background pool is disabled, Hub worker reuses the foreground `baseUrl`. When it is enabled
with `deployRuntime=false`, `background.baseUrl` is required. The chart continues wiring Hub and the
worker but omits the bundled TEI Deployments, StatefulSet, Services, PVC, HPAs, and PDB.

For an independently managed OpenAI-compatible runtime or managed Vertex provider, use
`hub.embeddingClient` instead of `hub.embeddings`. Set `provider`, `model`, and the provider-specific
endpoint or project/location values. `apiBaseUrl` and `workerBaseUrl` can route search and background
embedding to separate endpoints. When `workerBaseUrl` is empty, the worker uses `apiBaseUrl`, then
`baseUrl`; the API uses `apiBaseUrl`, then `baseUrl`. API-key providers read a Kubernetes Secret through
`auth.existingSecret`; Vertex uses Application Default Credentials. For example:

```yaml
hub:
  embeddingClient:
    enabled: true
    provider: openai
    model: configured-model
    apiBaseUrl: https://foreground.example.com/v1
    workerBaseUrl: https://background.example.com/v1
    auth:
      existingSecret: embedding-provider-key
    maxConcurrent: "16"
    batchSize: "8"
```

When `embeddingClient.enabled=true`, its values manage the matching embedding environment variables
and take precedence over `hub.env` and `hub.worker.env`. Copy existing tuning such as
`EMBEDDING_MAX_CONCURRENT`, `EMBEDDING_BATCH_SIZE`, input limits, and job deadlines into the
corresponding `embeddingClient` values before switching modes. `responseModel` is optional; set it
only when the provider reports a stable model name that Hub should validate exactly.
`EMBEDDING_MAX_ATTEMPTS`, `EMBEDDING_HTTP_DISABLE_KEEP_ALIVES`, and `EMBEDDING_RECONCILE_*` have no
`embeddingClient` fields; move explicit overrides to `hub.env` or `hub.worker.env` when switching.

The worker performs a real provider preflight before consuming embedding queues. Its default timeout,
refresh interval, last-success validity, and degraded-job snooze are 10, 60, 120, and 30 seconds.
`hub.worker.embeddingPreflight` can override each value; omitted values use the Hub defaults or
values supplied by the Hub Secret. `hub.worker.embeddingReadiness.enabled` adds a local exec probe
and writable marker volume; it requires a Hub release containing
[formbricks/hub#161](https://github.com/formbricks/hub/pull/161). The chart's pinned Hub 0.15.0
image supports that command; explicit 0.14.0 through 0.14.2 digests or tags are rejected.
The marker path must be an absolute path below `/`,
configured only through `hub.worker.embeddingReadiness.path`.
When using a worker PDB with `minAvailable`, set `hub.worker.pdb.unhealthyPodEvictionPolicy: AlwaysAllow`
so a provider outage does not block node drains on NotReady workers.

For sustained background throughput, enable the worker-only TEI pool. Hub API and semantic-search
queries continue to use the foreground service; only `hub-worker` receives the background URL and
micro-batch settings:

```yaml
hub:
  embeddings:
    enabled: true
    background:
      enabled: true
      maxConcurrent: "48"
      batchSize: "8"
      batchMaxWaitMs: "100"
      batchMaxInFlight: "12"
      httpDisableKeepAlives: "true"
      persistence:
        storageClass: gp3
      resources:
        requests:
          cpu: "8"
          memory: 8Gi
      autoscaling:
        enabled: true
        minReplicas: 1
        maxReplicas: 6
```

The background pool is a StatefulSet with one retained RWO cache PVC per replica. Before a planned
backfill, temporarily set both autoscaling replica bounds to the desired pre-warmed count and wait
for every pod to become Ready. Restore the steady-state bounds after the backlog drains.
An existing `hub.worker.env.EMBEDDING_HTTP_DISABLE_KEEP_ALIVES` override remains supported and takes
precedence over `hub.embeddings.background.httpDisableKeepAlives` during chart upgrades.

Embedding backfills are opt-in and never render a Job unless `hub.embeddingBackfill.enabled=true`.
They can use either `hub.embeddings` or `hub.embeddingClient` for provider and model settings.
Each deliberate run requires a new `runId`; start with `countOnly: true`, then use `tenantId` or
`maxRecords` to limit canary waves before an unlimited run. The selected Hub image must include
`/app/backfill-embeddings` (a release containing [formbricks/hub#121](https://github.com/formbricks/hub/pull/121));
older images cannot run this Job.

The Job name uses the first 20 characters of the normalized `runId`. Use a
distinct value after lowercasing and replacing runs outside `a-z`, `0-9`, and `-`
with a hyphen. The chart rejects IDs that would be truncated when
`hub.embeddingBackfill.extraVolumeMounts` is set.

Hub exports the durable missing-record count as
`hub_enrichment_pending_records{enrichment="taxonomy_embedding"}`. Alert when it remains above zero
while `hub_river_queue_depth{queue="embeddings"}` remains zero for 15 minutes; that detects a
stranded taxonomy backfill even when the UI progress bar has stopped moving.

The TEI service is internal-only (`ClusterIP`) and not exposed through ingress. For private or gated models, provide `hub.embeddings.huggingFace.token` or set `hub.embeddings.huggingFace.existingSecret`.

When TEI auth is enabled, configure the shared key through `hub.embeddings.auth.apiKey` or `hub.embeddings.auth.existingSecret`; the chart manages both TEI `API_KEY` and Hub `EMBEDDING_PROVIDER_API_KEY` from that source.

Configure Hub enrichment providers through `hub.env`. API-key providers can keep their secrets in
`hub.existingSecret`. Providers that need credential files, custom CA bundles, or other pod-level
configuration can use the provider-neutral `hub.extraVolumes` and `hub.extraVolumeMounts`
settings, which apply to both Hub API and hub-worker.

For example, a Vertex AI deployment can mount an existing Google credential JSON Secret and point
Application Default Credentials at it:

```yaml
hub:
  extraVolumes:
    - name: google-cloud-credentials
      secret:
        secretName: formbricks-app-secrets
        items:
          - key: GOOGLE_APPLICATION_CREDENTIALS_JSON
            path: credentials.json

  extraVolumeMounts:
    - name: google-cloud-credentials
      mountPath: /var/run/secrets/formbricks/google
      readOnly: true

  env:
    GOOGLE_APPLICATION_CREDENTIALS: /var/run/secrets/formbricks/google/credentials.json
    SENTIMENT_PROVIDER: google-gemini
    SENTIMENT_MODEL: gemini-2.5-flash
    SENTIMENT_GOOGLE_CLOUD_PROJECT: your-google-cloud-project
    SENTIMENT_GOOGLE_CLOUD_LOCATION: global
```

The chart renders these additions unchanged into both Hub processes. Keep credential values out of
values files and reference existing Kubernetes Secrets instead.

Autoscaling is opt-in for Hub API, Hub worker, and the embeddings runtime. If you scale the embeddings runtime above one replica while persistence is enabled, the cache PVC must support `ReadWriteMany`; otherwise set `hub.embeddings.persistence.enabled=false` or provide a compatible `existingClaim`.

## Web AI with self-hosted Qwen/vLLM

The chart can optionally deploy a Formbricks-provided Qwen runtime through the `vllm-stack` dependency. It is disabled by default so existing installs keep using their current AI provider settings.

To deploy the bundled Qwen/vLLM runtime and automatically point the Formbricks app at it:

```yaml
llm:
  enabled: true
```

This renders the vLLM router and Qwen serving engine, then injects these app env vars unless you override them in `deployment.env`:

```yaml
AI_PROVIDER: openai-compatible
AI_MODEL: qwen3-14b-awq
AI_OPENAI_COMPATIBLE_BASE_URL: http://<release-name>-router-service:8000/v1
AI_OPENAI_COMPATIBLE_PROVIDER_NAME: vllm
AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: "1"
```

Set `llm.autoConfigureApp=false` to deploy the bundled runtime without injecting Formbricks app AI env vars.

If you manage your own LLM runtime, keep `llm.enabled=false` and point the web app at your OpenAI-compatible `/v1` endpoint through `deployment.env`.

Only set these variables when you use `AI_PROVIDER=openai-compatible`; Google Vertex, AWS Bedrock, and Azure continue to use their own provider-specific variables.

```yaml
deployment:
  env:
    AI_PROVIDER: openai-compatible
    AI_MODEL: qwen3-14b-awq
    AI_OPENAI_COMPATIBLE_BASE_URL: http://vllm:8000/v1
    AI_OPENAI_COMPATIBLE_PROVIDER_NAME: vllm
    AI_OPENAI_COMPATIBLE_SUPPORTS_STRUCTURED_OUTPUTS: "1"
    AI_OPENAI_COMPATIBLE_API_KEY:
      valueFrom:
        secretKeyRef:
          name: formbricks-ai-secrets
          key: AI_OPENAI_COMPATIBLE_API_KEY
```

Optional JSON fields such as `AI_OPENAI_COMPATIBLE_HEADERS_JSON` and `AI_OPENAI_COMPATIBLE_QUERY_PARAMS_JSON` can use the same `valueFrom.secretKeyRef` pattern. If you use External Secrets, render a dedicated Secret and reference it from `deployment.env`:

```yaml
externalSecret:
  enabled: true
  files:
    ai-secrets:
      data:
        AI_OPENAI_COMPATIBLE_API_KEY:
          remoteRef:
            key: formbricks/qwen-vllm
            property: apiKey
```

## AI Taxonomy Beta

The chart can optionally deploy the standalone AI taxonomy service. It is disabled by default and remains internal
to the cluster through a `ClusterIP` service.

No cloud LLM is hardwired into the chart. `taxonomy.llm.provider` defaults to the OpenAI-compatible protocol and
`taxonomy.llm.model` is operator-selectable. The taxonomy runtime currently provides these adapters:

| Provider value | Use case | Provider-specific values |
| --- | --- | --- |
| `openai-compatible` | Bundled vLLM, OpenAI, or another compatible `/v1` endpoint | `baseUrl` and `existingSecret` |
| `bedrock` | A model available through Amazon Bedrock | `bedrock.region`; AWS credentials come from an IAM role bound to `taxonomy.serviceAccount`, or from a Secret |
| `vertex-gemini` | Gemini through Google Vertex AI | `vertex.project`, `vertex.location`, and `vertex.existingSecret` |

Only the selected adapter's environment variables and credentials are rendered. Provider-specific blocks for the
other adapters remain inactive. The selected model and its exact context window must satisfy `/v1/preflight`.

To deploy taxonomy and reuse the bundled Qwen/vLLM runtime:

```yaml
llm:
  enabled: true
  servingEngineSpec:
    modelSpec:
      - name: qwen
        enabled: true
        repository: vllm/vllm-openai
        tag: v0.14.0
        modelURL: Qwen/Qwen3-14B-AWQ
        replicaCount: 1
        requestCPU: 4
        requestMemory: 24Gi
        limitCPU: 8
        limitMemory: 32Gi
        requestGPU: 1
        requestGPUType: nvidia.com/gpu
        pvcStorage: 100Gi
        runtimeClassName: ""
        shmSize: 8Gi
        vllmConfig:
          maxModelLen: 65536
          dtype: float16
          tensorParallelSize: 1
          maxNumSeqs: 8
          gpuMemoryUtilization: 0.9
          extraArgs:
            - --served-model-name
            - qwen3-14b-awq
            - --default-chat-template-kwargs
            - '{"enable_thinking": false}'
        lmcacheConfig:
          enabled: false
        keda:
          enabled: false

taxonomy:
  enabled: true
  llm:
    bundledModelSpecName: qwen
    structuredOutputMode: json-schema
    contextWindowTokens: "65536"
```

When applying this as a Helm override, preserve the bundled model defaults and raise the selected model's
`vllmConfig.maxModelLen` to the same value. `taxonomy.llm.bundledModelSpecName` selects the enabled `modelSpec`
entry whose deployment limit the chart checks. It may be omitted when exactly one model is enabled, but is
required when multiple bundled models are enabled. Helm replaces lists supplied through values or `--set`, so
copy the complete `modelSpec` entry into the override; a partial list item discards required image and resource
fields.

The bounded maximum-size hierarchy request requires at least 58,176 context tokens with the default output
and reserve budgets. This uses a conservative one-token-per-UTF-8-byte input bound instead of an average
tokenization ratio. The chart's general-purpose bundled vLLM default remains 8,192 tokens so existing
non-taxonomy installs do not pay the KV-cache cost; taxonomy operators must explicitly raise the selected model
deployment limit as shown above. The chart requires the configured context window and, for a bundled model,
checks it against that selected deployment's `maxModelLen`. Taxonomy startup and `/ready` remain authoritative
for the full prompt, output, and reserve calculation and for external provider/model preflight.

`taxonomy.maxClusters` remains configurable for upgrade compatibility, but production Taxonomy images enforce
the 80-cluster quality invariant at startup. The Taxonomy and Hub runtimes likewise validate their own retry,
timeout, heartbeat, stale-run, and total-run settings. Two relations span processes, so the chart checks them at
render time: `taxonomy.terminationGracePeriodSeconds` must be at least `taxonomy.runDeadlineSeconds` + 30, and,
when `taxonomy.autoConfigureHub=true`, `taxonomy.hubStaleRunTimeoutSeconds` must exceed
`taxonomy.runDeadlineSeconds`. Keep the default 30-second heartbeat well below the 1,800-second
stale-run timeout; a heartbeat value of `0` intentionally disables heartbeats in supporting Taxonomy images.

When `taxonomy.enabled=true`, the chart creates the taxonomy Deployment and Service, creates or uses the
configured Secrets, then injects these Hub API env vars unless `taxonomy.autoConfigureHub=false`:

```yaml
TAXONOMY_SERVICE_URL: http://formbricks-taxonomy:8000
TAXONOMY_SERVICE_TOKEN: <from taxonomy auth secret>
HUB_INTERNAL_API_TOKEN: <from taxonomy auth secret>
TAXONOMY_STUCK_RUN_TIMEOUT_SECONDS: "1800"
TAXONOMY_REAPER_INTERVAL_SECONDS: "60"
```

If `llm.enabled=true` and `taxonomy.llm.baseUrl` is empty, taxonomy uses the bundled vLLM router at
`http://<release-name>-router-service:8000/v1`. To use an external OpenAI-compatible LLM instead:

```yaml
taxonomy:
  enabled: true
  llm:
    provider: openai-compatible
    model: qwen3-14b-awq
    baseUrl: http://my-llm-gateway:8000/v1
    existingSecret: taxonomy-llm-secret
    structuredOutputMode: json-object
    contextWindowTokens: "65536"
```

Generic OpenAI-compatible endpoints default to JSON-object mode; set `json-schema` only after the exact
deployment passes preflight. Vertex selects JSON Schema automatically. Bedrock selects prompt-only mode unless
you opt an exact supported model into schema mode.

To use Amazon Bedrock instead:

```yaml
taxonomy:
  enabled: true
  llm:
    provider: bedrock
    model: your-bedrock-model-id
    contextWindowTokens: "200000"
    bedrock:
      region: us-east-1
```

Bedrock needs a taxonomy image of version 0.1.6 or later (the chart default, `0.2.0`, qualifies); earlier images
ship without the AWS SDK and fail on the first Bedrock request whichever way credentials are supplied. Set
`taxonomy.image.tag` (or `taxonomy.image.digest`) accordingly.

Prefer an IAM role delivered to the pod through EKS Pod Identity or IRSA. Give Taxonomy its own ServiceAccount
so the role reaches only this pod, not the web app or migration job that share `rbac.serviceAccount`:

```yaml
taxonomy:
  serviceAccount:
    create: true
    # IRSA only. For EKS Pod Identity, omit the annotation and create a Pod Identity association for
    # the ServiceAccount (default name: formbricks-taxonomy, or <nameOverride>-taxonomy).
    annotations:
      eks.amazonaws.com/role-arn: arn:aws:iam::123456789012:role/formbricks-taxonomy-bedrock
```

The role needs `bedrock:InvokeModel` on the configured model. For IRSA, its trust policy `sub` must be
`system:serviceaccount:<namespace>:<ServiceAccount name>`; the name is `formbricks-taxonomy` unless you set
`nameOverride` or `taxonomy.serviceAccount.name`. To bind a ServiceAccount you manage yourself, set
`taxonomy.serviceAccount.name` and leave `create: false`; annotate that ServiceAccount directly. If role-based
credentials are unavailable, create a Kubernetes Secret outside the values file and load it
through `taxonomy.envFrom` so the AWS SDK can read `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and, when
required, `AWS_SESSION_TOKEN`:

```yaml
taxonomy:
  envFrom:
    - secretRef:
        name: taxonomy-aws-credentials
```

Never put AWS credentials in `taxonomy.env`, a committed values file, or `--set` arguments.

The chart runs Taxonomy as UID/GID 65532 with a read-only root filesystem and a writable `/tmp` volume. Its
`UV_CACHE_DIR` default keeps older `v0.1.0` images usable under these settings. Set
`taxonomy.securityContext` and `taxonomy.podSecurityContext` for custom images that use a different UID or GID.

### Upgrading a custom Taxonomy image

The new Taxonomy security defaults are a breaking change for custom images that require root or write outside
`/tmp`: those images may fail to start after an upgrade. Set `taxonomy.securityContext.runAsUser` and
`runAsGroup`, plus `taxonomy.podSecurityContext.fsGroup`, to match the image's UID/GID. For other writable paths, set
`taxonomy.securityContext.readOnlyRootFilesystem: false` or add writable volume mounts to a customized
Deployment. Root-only images also need `taxonomy.securityContext.runAsNonRoot: false`, where the cluster's
admission policy permits it.

The older `v0.1.0` taxonomy image exposes public `/health`, so the chart uses it for both liveness and readiness
probes. Newer images that implement the readiness contract also expose `/ready` for cached Hub-auth,
context-budget, provider, and structured-output readiness; set `taxonomy.probes.readinessProbe.httpGet.path` to
`/ready` only with such an image. Use authenticated `/v1/preflight` as an operator check after install:

```sh
kubectl exec -n formbricks deploy/formbricks-taxonomy -- \
  python -c 'import os, urllib.request; req = urllib.request.Request("http://127.0.0.1:8000/v1/preflight", headers={"Authorization": "Bearer " + os.environ["TAXONOMY_SERVICE_TOKEN"]}); print(urllib.request.urlopen(req, timeout=10).read().decode())'
```

To use Gemini on Vertex AI instead of an OpenAI-compatible endpoint:

```yaml
taxonomy:
  enabled: true
  llm:
    provider: vertex-gemini
    model: gemini-2.5-flash
    contextWindowTokens: "1048576"
    vertex:
      project: example-project-id
      location: us-central1
      existingSecret: taxonomy-vertex-credentials
```

The `taxonomy-vertex-credentials` secret must contain `TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON` with service-account
JSON that can call Vertex AI.

The taxonomy service currently loads Vertex credentials only from that JSON, so GKE Workload Identity cannot replace
the key yet. `taxonomy.serviceAccount` still gives the pod its own identity, which a key-less Workload Identity
setup will bind to once the service falls back to Application Default Credentials.

## Hub and Taxonomy metrics and structured logs

Hub and the taxonomy service can export OpenTelemetry metrics over OTLP/HTTP, and Hub can additionally export
traces. Configure the standard `OTEL_*` environment variables through the existing `hub.env` and `taxonomy.env`
maps; no chart-specific collector values are required. The example below uses a SigNoz collector in the `signoz`
namespace and labels both services as `production`. Replace the collector DNS name and `deployment.environment`
with values matching each cluster and environment:

```yaml
hub:
  env:
    LOG_FORMAT: json
    OTEL_METRICS_EXPORTER: otlp
    OTEL_TRACES_EXPORTER: otlp
    OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
    OTEL_EXPORTER_OTLP_ENDPOINT: http://signoz-otel-collector.signoz.svc.cluster.local:4318
    OTEL_RESOURCE_ATTRIBUTES: deployment.environment=production,service.namespace=formbricks

taxonomy:
  env:
    LOG_FORMAT: json
    OTEL_METRICS_EXPORTER: otlp
    OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
    OTEL_EXPORTER_OTLP_ENDPOINT: http://signoz-otel-collector.signoz.svc.cluster.local:4318
    OTEL_SERVICE_NAME: formbricks-taxonomy
    OTEL_RESOURCE_ATTRIBUTES: deployment.environment=production,service.namespace=formbricks
```

`OTEL_TRACES_EXPORTER` is set for Hub only, and it is what puts `trace_id` and `span_id` in Hub's logs — Hub
stamps them onto a log record only when tracing is enabled. Without it, Hub's JSON logs carry `request_id` alone
and Hub warns `tracing not enabled (OTEL_TRACES_EXPORTER empty or unset)` at startup. The taxonomy service exports
metrics but does not emit traces, so the variable is deliberately absent from `taxonomy.env`; it correlates its
logs through `request_id` and `run_id`, both of which Hub also logs, so a run can still be followed across the two
services.

`OTEL_SERVICE_NAME` is set for the taxonomy service but deliberately not for Hub. `hub.env` is applied to both
the Hub API and the Hub worker Deployments, so setting it there would report two different processes under one
`service.name` and make them indistinguishable at the collector. Hub already names each binary itself —
`hub-api` and `hub-worker` — and only falls back to that when the variable is unset, so leaving it out is what
keeps them apart. If you do want custom names, override per component in `hub.worker.env` rather than widening
`hub.env`. The taxonomy service has no such built-in default and would report `unknown_service` without it.

Both blocks need recent images. Hub reads `LOG_FORMAT` from 0.8.3 onward, and the taxonomy service's
OpenTelemetry and JSON-logging support is newer than `v0.1.0`. Older images ignore these variables entirely
rather than failing, so applying them ahead of the image bump is silent — expect text logs and no taxonomy
metrics until each image is new enough.

Hub's metric attributes are restricted to a fixed, low-cardinality set — for its taxonomy metrics that is
`scope_type`, `status`, `failure_code`, and `reason`. Run, request, tenant, source, and field identifiers are
emitted only in correlated JSON logs. Prompt text, feedback, model output, embeddings, credentials, authorization
tokens, provider response bodies, and collector URLs are never telemetry fields.

## Migration Job compatibility rollback

This chart restores a writable root filesystem for the migration Job and stops applying
`deployment.containerSecurityContext` to its containers. This is a breaking change for namespaces enforcing
Restricted Pod Security: admission can reject the Job and block an upgrade. Before upgrading, adjust the
namespace admission policy to permit this Job, or retain a hardened chart with a compatible application image.
If admission rejects the Job, roll back to the previous compatible chart and image combination before retrying.

The migration Job uses the image's default user unless `deployment.securityContext.runAsUser` overrides it.
For the Formbricks 6.0.2 image, use UID 1001 (the image default): its migration runner needs ownership of
`/home/nextjs/packages/database` to remove and recreate the staging directory. An arbitrary UID, such as 1234,
can fail with a permission error even though the root filesystem is writable. A custom image must provide
matching ownership for its configured UID.

## Web container security context

`deployment.containerSecurityContext` applies to the web container. It defaults to a read-only root filesystem,
`runAsNonRoot`, `runAsUser: 1001` (the image's `nextjs` user), no privilege escalation, and all capabilities
dropped. With a read-only root, the chart mounts `emptyDir` volumes on `/tmp`, the Next.js cache, and — when
`migration.enabled=false` — the Prisma migration staging directory. A path you mount yourself through
`deployment.extraVolumeMounts` replaces the chart's mount.

The migration Job uses `deployment.securityContext` at the Pod level and retains a writable root filesystem.
It does not inherit `deployment.containerSecurityContext` or mount the Prisma staging directory, so older
migration runners can remove and recreate that directory. Namespaces enforcing the `restricted` Pod Security
standard may reject the migration Job because it does not enforce the required container-level controls.

Upgrading from a chart that did not render the web container context:

- Container-level fields win over `deployment.securityContext`. If you set a custom
  `deployment.securityContext.runAsUser`, set `deployment.containerSecurityContext.runAsUser` to the same UID,
  or the web container runs as `1001`.
- A custom image or extension that writes anywhere else needs a writable mount through
  `deployment.extraVolumes` / `deployment.extraVolumeMounts`, or `readOnlyRootFilesystem: false`.
- When `migration.enabled=false`, the web container needs an image whose migration runner empties its staging
  directory in place: Formbricks 6.1.0 or later. Older images cannot remove the mount point and fail with
  `EROFS: read-only file system, rmdir '/home/nextjs/packages/database/.prisma-migrations'`.
  Keep the migration Job enabled so startup migrations are skipped, or set
  `deployment.containerSecurityContext.readOnlyRootFilesystem: false` for startup migrations on an older image.

## Pod Security Standards

The `restricted` Pod Security Standard requires a seccomp profile on every Pod. The chart defaults to
`RuntimeDefault`, the container runtime's default seccomp filter, at two levels:

- `deployment.securityContext.seccompProfile` sets it at the Pod level for the web Deployment, the migration Job
  and the AuthZed initialization Job, so it also covers their init containers (`wait-for-database`) and any
  sidecars you add. The migration Job takes no container-level context, so the Pod level is the one place that
  reaches both of its containers.
- `cube.containerSecurityContext.seccompProfile` sets it on the Cube container, next to Cube's other container
  defaults.

The Formbricks image runs under Docker's default seccomp profile in every Docker Compose install, and
`RuntimeDefault` in containerd and CRI-O is derived from the same profile. To use a custom profile, set the type to
`Localhost` and set `localhostProfile`; to switch the filter off, set the type to `Unconfined`; to leave seccomp to
the cluster (for example a kubelet `--seccomp-default`), set `seccompProfile` to `null`:

```yaml
deployment:
  securityContext:
    seccompProfile:
      type: Localhost
      localhostProfile: profiles/formbricks.json
```

Upgrading from a chart without these defaults: the web Pod, the migration and AuthZed initialization Jobs and
Cube start with the seccomp filter on. Your `deployment.securityContext` values are merged over the default, so
setting other fields keeps the profile. A custom image or sidecar that needs a syscall the runtime's default
profile blocks fails with `EPERM`; set a `Localhost` profile that allows it, or `Unconfined`.

With default values, these workloads meet `restricted`:

- the web Deployment
- the AuthZed initialization Job
- Cube
- the bundled PostgreSQL, the SpiceDB operator and the SpiceDB database bootstrap Job
- taxonomy, when enabled
- the online upgrade Job, when `upgrade.mode` selects it

These don't, and need a namespace exemption or a less strict level:

- the migration Job: it keeps a writable root and the image's default user, and sets no container-level controls
  (see [Migration Job compatibility rollback](#migration-job-compatibility-rollback)).
- Hub API and its init containers, Hub worker and the Hub migration Job: their security contexts are fixed in
  the templates and set no seccomp profile and no `allowPrivilegeEscalation: false`. Hub API and Hub worker also
  keep their capabilities.
- the opt-in Hub embedding backfill Job.
- the bundled Valkey (`redis.master.podSecurityContext` and `containerSecurityContext` default to `{}`).
- the SpiceDB cluster Pods the operator creates, the self-hosted embeddings workloads, and the bundled vLLM and
  Envoy Gateway subcharts: their security settings come from the operator or the upstream charts.

## Values

| Key                                                                | Type   | Default                                                                     | Description                                               |
| ------------------------------------------------------------------ | ------ | --------------------------------------------------------------------------- | --------------------------------------------------------- |
| autoscaling.additionalLabels                                       | object | `{}`                                                                        |                                                           |
| autoscaling.annotations                                            | object | `{}`                                                                        |                                                           |
| autoscaling.behavior.scaleDown.policies[0].periodSeconds           | int    | `120`                                                                       |                                                           |
| autoscaling.behavior.scaleDown.policies[0].type                    | string | `"Pods"`                                                                    |                                                           |
| autoscaling.behavior.scaleDown.policies[0].value                   | int    | `1`                                                                         |                                                           |
| autoscaling.behavior.scaleDown.stabilizationWindowSeconds          | int    | `300`                                                                       |                                                           |
| autoscaling.behavior.scaleUp.policies[0].periodSeconds             | int    | `60`                                                                        |                                                           |
| autoscaling.behavior.scaleUp.policies[0].type                      | string | `"Pods"`                                                                    |                                                           |
| autoscaling.behavior.scaleUp.policies[0].value                     | int    | `2`                                                                         |                                                           |
| autoscaling.behavior.scaleUp.stabilizationWindowSeconds            | int    | `60`                                                                        |                                                           |
| autoscaling.enabled                                                | bool   | `true`                                                                      |                                                           |
| autoscaling.maxReplicas                                            | int    | `10`                                                                        |                                                           |
| autoscaling.metrics[0].resource.name                               | string | `"cpu"`                                                                     |                                                           |
| autoscaling.metrics[0].resource.target.averageUtilization          | int    | `60`                                                                        |                                                           |
| autoscaling.metrics[0].resource.target.type                        | string | `"Utilization"`                                                             |                                                           |
| autoscaling.metrics[0].type                                        | string | `"Resource"`                                                                |                                                           |
| autoscaling.metrics[1].resource.name                               | string | `"memory"`                                                                  |                                                           |
| autoscaling.metrics[1].resource.target.averageUtilization          | int    | `60`                                                                        |                                                           |
| autoscaling.metrics[1].resource.target.type                        | string | `"Utilization"`                                                             |                                                           |
| autoscaling.metrics[1].type                                        | string | `"Resource"`                                                                |                                                           |
| autoscaling.minReplicas                                            | int    | `1`                                                                         |                                                           |
| componentOverride                                                  | string | `""`                                                                        |                                                           |
| deployment.additionalLabels                                        | object | `{}`                                                                        |                                                           |
| deployment.additionalPodAnnotations                                | object | `{}`                                                                        |                                                           |
| deployment.additionalPodLabels                                     | object | `{}`                                                                        |                                                           |
| deployment.affinity                                                | object | `{}`                                                                        |                                                           |
| deployment.annotations                                             | object | `{}`                                                                        |                                                           |
| deployment.args                                                    | list   | `[]`                                                                        |                                                           |
| deployment.command                                                 | list   | `[]`                                                                        |                                                           |
| deployment.containerSecurityContext.allowPrivilegeEscalation       | bool   | `false`                                                                     |                                                           |
| deployment.containerSecurityContext.capabilities.drop[0]           | string | `"ALL"`                                                                     |                                                           |
| deployment.containerSecurityContext.readOnlyRootFilesystem         | bool   | `true`                                                                      |                                                           |
| deployment.containerSecurityContext.runAsNonRoot                   | bool   | `true`                                                                      |                                                           |
| deployment.containerSecurityContext.runAsUser                      | int    | `1001`                                                                      |                                                           |
| deployment.env                                                     | object | `{}`                                                                        | App container environment variables. Supports scalar values and `valueFrom` maps such as `secretKeyRef`. |
| deployment.envFrom                                                 | string | `nil`                                                                       | Additional app container environment sources from ConfigMaps or Secrets. |
| deployment.extraVolumeMounts                                       | list   | `[]`                                                                        | Additional app container volume mounts.                   |
| deployment.extraVolumes                                            | list   | `[]`                                                                        | Additional app pod volumes.                               |
| deployment.image.digest                                            | string | `""`                                                                        | When set, takes precedence over tag.                      |
| deployment.image.pullPolicy                                        | string | `"IfNotPresent"`                                                            |                                                           |
| deployment.image.repository                                        | string | `"ghcr.io/formbricks/formbricks"`                                           |                                                           |
| deployment.image.tag                                               | string | `""`                                                                        |                                                           |
| deployment.imagePullSecrets                                        | string | `""`                                                                        |                                                           |
| deployment.lifecycle                                               | object | `{}`                                                                        | Optional app container lifecycle hooks.                   |
| deployment.nodeSelector                                            | object | `{}`                                                                        |                                                           |
| deployment.ports.http.containerPort                                | int    | `3000`                                                                      |                                                           |
| deployment.ports.http.exposed                                      | bool   | `true`                                                                      |                                                           |
| deployment.ports.http.protocol                                     | string | `"TCP"`                                                                     |                                                           |
| deployment.ports.metrics.containerPort                             | int    | `9464`                                                                      |                                                           |
| deployment.ports.metrics.exposed                                   | bool   | `true`                                                                      |                                                           |
| deployment.ports.metrics.protocol                                  | string | `"TCP"`                                                                     |                                                           |
| deployment.probes.livenessProbe.failureThreshold                   | int    | `5`                                                                         |                                                           |
| deployment.probes.livenessProbe.httpGet.path                       | string | `"/health"`                                                                 |                                                           |
| deployment.probes.livenessProbe.httpGet.port                       | int    | `3000`                                                                      |                                                           |
| deployment.probes.livenessProbe.initialDelaySeconds                | int    | `10`                                                                        |                                                           |
| deployment.probes.livenessProbe.periodSeconds                      | int    | `10`                                                                        |                                                           |
| deployment.probes.livenessProbe.successThreshold                   | int    | `1`                                                                         |                                                           |
| deployment.probes.livenessProbe.timeoutSeconds                     | int    | `5`                                                                         |                                                           |
| deployment.probes.readinessProbe.failureThreshold                  | int    | `5`                                                                         |                                                           |
| deployment.probes.readinessProbe.httpGet.path                      | string | `"/health"`                                                                 |                                                           |
| deployment.probes.readinessProbe.httpGet.port                      | int    | `3000`                                                                      |                                                           |
| deployment.probes.readinessProbe.initialDelaySeconds               | int    | `10`                                                                        |                                                           |
| deployment.probes.readinessProbe.periodSeconds                     | int    | `10`                                                                        |                                                           |
| deployment.probes.readinessProbe.successThreshold                  | int    | `1`                                                                         |                                                           |
| deployment.probes.readinessProbe.timeoutSeconds                    | int    | `5`                                                                         |                                                           |
| deployment.probes.startupProbe.failureThreshold                    | int    | `30`                                                                        |                                                           |
| deployment.probes.startupProbe.periodSeconds                       | int    | `10`                                                                        |                                                           |
| deployment.probes.startupProbe.tcpSocket.port                      | int    | `3000`                                                                      |                                                           |
| deployment.reloadOnChange                                          | bool   | `false`                                                                     |                                                           |
| deployment.replicas                                                | int    | `1`                                                                         |                                                           |
| deployment.resources.limits.memory                                 | string | `"2Gi"`                                                                     |                                                           |
| deployment.resources.requests.cpu                                  | string | `"1"`                                                                       |                                                           |
| deployment.resources.requests.memory                               | string | `"1Gi"`                                                                     |                                                           |
| deployment.revisionHistoryLimit                                    | int    | `2`                                                                         |                                                           |
| deployment.securityContext.seccompProfile.type                     | string | `"RuntimeDefault"`                                                          | Pod seccomp profile for the web Pod and the migration and AuthZed initialization Jobs. |
| deployment.strategy.type                                           | string | `"RollingUpdate"`                                                           |                                                           |
| deployment.terminationGracePeriodSeconds                           | int    | `30`                                                                        | Time allowed for graceful Pod shutdown; must exceed any preStop drain. |
| deployment.tolerations                                             | list   | `[]`                                                                        |                                                           |
| deployment.topologySpreadConstraints                               | list   | `[]`                                                                        |                                                           |
| enterprise.enabled                                                 | bool   | `false`                                                                     | Deprecated compatibility value; it has no template effect. |
| enterprise.licenseKey                                              | string | `""`                                                                        | Adds the license to the chart-generated app Secret.       |
| externalSecret.enabled                                             | bool   | `false`                                                                     |                                                           |
| externalSecret.files                                               | object | `{}`                                                                        |                                                           |
| externalSecret.refreshInterval                                     | string | `"1h"`                                                                      |                                                           |
| externalSecret.secretStore.kind                                    | string | `"ClusterSecretStore"`                                                      |                                                           |
| externalSecret.secretStore.name                                    | string | `"aws-secrets-manager"`                                                     |                                                           |
| formbricks.mcpOauthJwksUrl                                         | string | `""`                                                                        | Optional internal JWKS fetch URL for trusted application networks. |
| formbricks.publicUrl                                               | string | `""`                                                                        |                                                           |
| formbricks.webappUrl                                               | string | `""`                                                                        |                                                           |
| hub.autoscaling.enabled                                            | bool   | `false`                                                                     |                                                           |
| hub.autoscaling.maxReplicas                                        | int    | `3`                                                                         |                                                           |
| hub.autoscaling.minReplicas                                        | int    | `1`                                                                         |                                                           |
| hub.enabled                                                        | bool   | `true`                                                                      |                                                           |
| hub.embeddings.auth.enabled                                        | bool   | `true`                                                                      |                                                           |
| hub.embeddings.auth.existingSecret                                 | string | `""`                                                                        |                                                           |
| hub.embeddings.auth.secretKey                                      | string | `"EMBEDDING_PROVIDER_API_KEY"`                                              |                                                           |
| hub.embeddings.background.autoscaling.enabled                      | bool   | `false`                                                                     |                                                           |
| hub.embeddings.background.autoscaling.maxReplicas                  | int    | `6`                                                                         |                                                           |
| hub.embeddings.background.autoscaling.minReplicas                  | int    | `1`                                                                         |                                                           |
| hub.embeddings.background.baseUrl                                  | string | `""`                                                                        | Defaults to the worker-only background TEI service URL.   |
| hub.embeddings.background.batchMaxInFlight                         | string | `"1"`                                                                       |                                                           |
| hub.embeddings.background.batchMaxWaitMs                           | string | `"25"`                                                                      |                                                           |
| hub.embeddings.background.batchSize                                | string | `"1"`                                                                       |                                                           |
| hub.embeddings.background.enabled                                  | bool   | `false`                                                                     |                                                           |
| hub.embeddings.background.httpDisableKeepAlives                    | string | `"false"`                                                                 | Opens a new worker provider connection per request. Existing `hub.worker.env` override wins. |
| hub.embeddings.background.maxConcurrent                            | string | `"5"`                                                                       |                                                           |
| hub.embeddings.background.persistence.enabled                      | bool   | `true`                                                                      |                                                           |
| hub.embeddings.background.persistence.size                         | string | `"10Gi"`                                                                    | One retained cache volume per StatefulSet replica.        |
| hub.embeddings.background.persistence.storageClass                 | string | `""`                                                                        |                                                           |
| hub.embeddings.background.replicas                                 | int    | `1`                                                                         | Used when background autoscaling is disabled.             |
| hub.embeddings.background.resources.requests.cpu                   | string | `"8"`                                                                       |                                                           |
| hub.embeddings.background.resources.requests.memory                | string | `"8Gi"`                                                                     |                                                           |
| hub.embeddings.autoscaling.enabled                                 | bool   | `false`                                                                     |                                                           |
| hub.embeddings.autoscaling.maxReplicas                             | int    | `2`                                                                         |                                                           |
| hub.embeddings.autoscaling.minReplicas                             | int    | `1`                                                                         |                                                           |
| hub.embeddings.baseUrl                                             | string | `""`                                                                        | Defaults to the internal TEI service URL ending in `/v1`. |
| hub.embeddings.deployRuntime                                       | bool   | `true`                                                                      | Deploy the bundled TEI workloads.                        |
| hub.embeddings.enabled                                             | bool   | `false`                                                                     |                                                           |
| hub.embeddings.extraArgs                                           | list   | `["--dtype","float16"]`                                                     | Additional args appended to the generated TEI args.       |
| hub.embeddings.huggingFace.existingSecret                          | string | `""`                                                                        |                                                           |
| hub.embeddings.huggingFace.token                                   | string | `""`                                                                        |                                                           |
| hub.embeddings.huggingFace.tokenKey                                | string | `"HF_TOKEN"`                                                                |                                                           |
| hub.embeddings.image.digest                                        | string | `""`                                                                        | Optional sha256 digest; renders repository:tag@digest.    |
| hub.embeddings.image.pullPolicy                                    | string | `"IfNotPresent"`                                                            |                                                           |
| hub.embeddings.image.repository                                    | string | `"ghcr.io/huggingface/text-embeddings-inference"`                           |                                                           |
| hub.embeddings.image.tag                                           | string | `"cpu-1.10"`                                                                | Default tag is pinned to its tested digest.               |
| hub.embeddings.maxConcurrent                                       | string | `"5"`                                                                       |                                                           |
| hub.embeddings.model                                               | string | `"Alibaba-NLP/gte-multilingual-base"`                                       |                                                           |
| hub.embeddings.persistence.enabled                                 | bool   | `true`                                                                      |                                                           |
| hub.embeddings.persistence.mountPath                               | string | `"/data"`                                                                   |                                                           |
| hub.embeddings.persistence.size                                    | string | `"10Gi"`                                                                    |                                                           |
| hub.embeddings.pdb.enabled                                         | bool   | `false`                                                                     |                                                           |
| hub.embeddings.port                                                | int    | `8080`                                                                      |                                                           |
| hub.embeddings.prometheusPort                                      | int    | `9000`                                                                      |                                                           |
| hub.embeddings.replicas                                            | int    | `1`                                                                         |                                                           |
| hub.embeddings.resources.limits.memory                             | string | `"8Gi"`                                                                     |                                                           |
| hub.embeddings.resources.requests.cpu                              | string | `"4"`                                                                       |                                                           |
| hub.embeddings.resources.requests.memory                           | string | `"8Gi"`                                                                     |                                                           |
| hub.embeddings.runtime                                             | string | `"tei"`                                                                     |                                                           |
| hub.embeddings.servedModelName                                     | string | `""`                                                                        | Defaults to `hub.embeddings.model`.                       |
| hub.embeddings.service.port                                        | int    | `8080`                                                                      |                                                           |
| hub.embeddings.service.type                                        | string | `"ClusterIP"`                                                               |                                                           |
| hub.env                                                            | object | `{}`                                                                        |                                                           |
| hub.embeddingBackfill.countOnly                                    | bool   | `true`                                                                      | Preview missing records without enqueueing.               |
| hub.embeddingBackfill.enabled                                      | bool   | `false`                                                                     |                                                           |
| hub.embeddingBackfill.extraVolumeMounts                            | list   | `[]`                                                                        | Mounts from `hub.extraVolumes` for the backfill Job.       |
| hub.embeddingBackfill.maxRecords                                   | int    | `0`                                                                         | Zero means unlimited.                                     |
| hub.embeddingBackfill.runId                                        | string | `""`                                                                        | Required unique identifier for each enabled Job run.      |
| hub.embeddingBackfill.taxonomy                                     | bool   | `false`                                                                     | Use taxonomy-translated embedding input.                  |
| hub.embeddingBackfill.tenantId                                     | string | `""`                                                                        | Restrict the run to one tenant.                           |
| hub.embeddingClient.apiBaseUrl                                     | string | `""`                                                                        | Foreground provider endpoint.                             |
| hub.embeddingClient.auth.existingSecret                            | string | `""`                                                                        | Secret for API-key providers.                             |
| hub.embeddingClient.auth.secretKey                                 | string | `"EMBEDDING_PROVIDER_API_KEY"`                                              | Key within the provider Secret.                           |
| hub.embeddingClient.baseUrl                                        | string | `""`                                                                        | Shared OpenAI-compatible endpoint fallback.               |
| hub.embeddingClient.batchMaxInFlight                               | string | `"1"`                                                                       | Maximum concurrent batch requests.                        |
| hub.embeddingClient.batchMaxWaitMs                                 | string | `"25"`                                                                      | Maximum batch collection wait in milliseconds.            |
| hub.embeddingClient.batchSize                                      | string | `"1"`                                                                       | Document batch size; 1 disables batching.                 |
| hub.embeddingClient.enabled                                        | bool   | `false`                                                                     | Enables an external embedding provider.                   |
| hub.embeddingClient.googleCloudLocation                            | string | `""`                                                                        | Required for Vertex.                                      |
| hub.embeddingClient.googleCloudProject                             | string | `""`                                                                        | Required for Vertex.                                      |
| hub.embeddingClient.jobTimeoutSeconds                              | string | `"60"`                                                                      | Worker embedding job deadline.                            |
| hub.embeddingClient.maxConcurrent                                  | string | `"5"`                                                                       | Worker embedding concurrency.                             |
| hub.embeddingClient.maxInputBytes                                  | string | `"12000"`                                                                   | Provider input cap in UTF-8 bytes.                        |
| hub.embeddingClient.model                                          | string | `""`                                                                        | Requested embedding model.                                |
| hub.embeddingClient.normalize                                      | string | `"false"`                                                                   | Normalize returned vectors.                               |
| hub.embeddingClient.provider                                       | string | `""`                                                                        | openai, google, or google-gemini.                         |
| hub.embeddingClient.responseModel                                  | string | `""`                                                                        | Opt-in exact response-model validation.                   |
| hub.embeddingClient.workerBaseUrl                                  | string | `""`                                                                        | Background provider endpoint.                             |
| hub.existingSecret                                                 | string | `""`                                                                        |                                                           |
| hub.extraVolumeMounts                                              | list   | `[]`                                                                        | Additional volume mounts for Hub API and worker.          |
| hub.extraVolumes                                                   | list   | `[]`                                                                        | Additional pod volumes for Hub API and worker.            |
| hub.image.digest                                                   | string | `"sha256:a243c35fab23817194b44a6ec7a23646e8da092d753fe16dcd1eb8008f6f9f65"` | When set, takes precedence over tag (immutable pin).      |
| hub.image.pullPolicy                                               | string | `"IfNotPresent"`                                                            |                                                           |
| hub.image.repository                                               | string | `"ghcr.io/formbricks/hub"`                                                  |                                                           |
| hub.image.tag                                                      | string | `"0.15.0"`                                                                  | Fallback when digest is empty.                            |
| hub.migration.activeDeadlineSeconds                                | int    | `3600`                                                                      | All attempts together; Helm's `--timeout` also applies.   |
| hub.migration.backoffLimit                                         | int    | `3`                                                                         |                                                           |
| hub.migration.extraVolumeMounts                                    | list   | `[]`                                                                        | Mounts from `hub.extraVolumes` for Hub migrations.        |
| hub.migration.ttlSecondsAfterFinished                              | int    | `300`                                                                       |                                                           |
| hub.migration.waitForFormbricksMigration.enabled                   | bool   | `true`                                                                      |                                                           |
| hub.migration.waitForFormbricksMigration.extraVolumeMounts          | list   | `[]`                                                                        | Mounts from `hub.extraVolumes` for the wait container.     |
| hub.migration.waitForFormbricksMigration.intervalSeconds           | int    | `5`                                                                         |                                                           |
| hub.migration.waitForFormbricksMigration.maxAttempts               | int    | `180`                                                                       |                                                           |
| hub.migration.waitForFormbricksMigration.missingJobMaxAttempts     | int    | `12`                                                                        | Consecutive missing Job reads before using DB markers.    |
| hub.pdb.enabled                                                    | bool   | `false`                                                                     |                                                           |
| hub.replicas                                                       | int    | `1`                                                                         |                                                           |
| hub.resources.limits.memory                                        | string | `"512Mi"`                                                                   |                                                           |
| hub.resources.requests.cpu                                         | string | `"100m"`                                                                    |                                                           |
| hub.resources.requests.memory                                      | string | `"256Mi"`                                                                   |                                                           |
| hub.worker.autoscaling.enabled                                     | bool   | `false`                                                                     |                                                           |
| hub.worker.autoscaling.maxReplicas                                 | int    | `5`                                                                         |                                                           |
| hub.worker.autoscaling.minReplicas                                 | int    | `1`                                                                         |                                                           |
| hub.worker.embeddingPreflight.intervalSeconds                      | null   | `null`                                                                      | Synthetic probe refresh interval.                         |
| hub.worker.embeddingPreflight.snoozeSeconds                        | null   | `null`                                                                      | Delay for claimed work while degraded.                    |
| hub.worker.embeddingPreflight.successTTLSeconds                    | null   | `null`                                                                      | Validity of the last successful probe.                    |
| hub.worker.embeddingPreflight.timeoutSeconds                       | null   | `null`                                                                      | Synthetic request deadline.                               |
| hub.worker.embeddingReadiness.enabled                              | bool   | `false`                                                                     | Requires Hub image containing hub#161.                    |
| hub.worker.embeddingReadiness.path                                 | string | `"/run/hub/embedding-ready"`                                                | Writable local marker path.                               |
| hub.worker.enabled                                                 | bool   | `true`                                                                      |                                                           |
| hub.worker.env                                                     | object | `{}`                                                                        |                                                           |
| hub.worker.pdb.enabled                                             | bool   | `false`                                                                     |                                                           |
| hub.worker.replicas                                                | int    | `1`                                                                         |                                                           |
| hub.worker.resources.limits.memory                                 | string | `"512Mi"`                                                                   |                                                           |
| hub.worker.resources.requests.cpu                                  | string | `"100m"`                                                                    |                                                           |
| hub.worker.resources.requests.memory                               | string | `"256Mi"`                                                                   |                                                           |
| hub.worker.waitForApi.enabled                                      | bool   | `true`                                                                      |                                                           |
| hub.worker.waitForApi.maxAttempts                                  | int    | `120`                                                                       | Health requests and retry delays are bounded to 5s each.  |
| ingress.annotations                                                | object | `{}`                                                                        |                                                           |
| ingress.enabled                                                    | bool   | `false`                                                                     |                                                           |
| ingress.hosts[0].host                                              | string | `"k8s.formbricks.com"`                                                      |                                                           |
| ingress.hosts[0].paths[0].path                                     | string | `"/"`                                                                       |                                                           |
| ingress.hosts[0].paths[0].pathType                                 | string | `"Prefix"`                                                                  |                                                           |
| ingress.hosts[0].paths[0].serviceName                              | string | `"formbricks"`                                                              |                                                           |
| ingress.ingressClassName                                           | string | `"alb"`                                                                     |                                                           |
| llm.autoConfigureApp                                               | bool   | `true`                                                                      | Inject OpenAI-compatible app env vars when bundled Qwen/vLLM is enabled. |
| llm.enabled                                                        | bool   | `false`                                                                     | Deploy bundled Qwen/vLLM through the optional vllm-stack dependency. |
| llm.formbricks.baseUrl                                             | string | `""`                                                                        | Defaults to `http://<release-name>-router-service:<llm.routerSpec.servicePort>/v1`. |
| llm.formbricks.model                                               | string | `"qwen3-14b-awq"`                                                           | Formbricks `AI_MODEL` value for the bundled runtime.      |
| llm.formbricks.providerName                                        | string | `"vllm"`                                                                    | Formbricks OpenAI-compatible provider display name.       |
| llm.formbricks.supportsStructuredOutputs                           | string | `"1"`                                                                       | Enables structured output usage for the bundled runtime.  |
| llm.routerSpec.enableRouter                                        | bool   | `true`                                                                      | Enable the vLLM router service.                           |
| llm.routerSpec.k8sServiceDiscoveryType                             | string | `"service-name"`                                                            | vLLM router Kubernetes service discovery mode.            |
| llm.routerSpec.servicePort                                         | int    | `8000`                                                                      | vLLM router service port used by the app base URL.        |
| llm.routerSpec.serviceType                                         | string | `"ClusterIP"`                                                               | vLLM router service type.                                 |
| llm.servingEngineSpec.enableEngine                                 | bool   | `true`                                                                      | Enable the vLLM serving engine.                           |
| llm.servingEngineSpec.modelSpec[0].modelURL                        | string | `"Qwen/Qwen3-14B-AWQ"`                                                      | Hugging Face model loaded by vLLM.                        |
| llm.servingEngineSpec.modelSpec[0].name                            | string | `"qwen"`                                                                    | vLLM model spec name.                                     |
| llm.servingEngineSpec.modelSpec[0].repository                      | string | `"vllm/vllm-openai"`                                                        | vLLM runtime image repository.                            |
| llm.servingEngineSpec.modelSpec[0].requestGPU                      | int    | `1`                                                                         | GPU request for the Qwen serving pod.                     |
| llm.servingEngineSpec.modelSpec[0].requestGPUType                  | string | `"nvidia.com/gpu"`                                                          | Kubernetes GPU resource key.                              |
| llm.servingEngineSpec.modelSpec[0].tag                             | string | `"v0.14.0"`                                                                 | vLLM runtime image tag.                                   |
| llm.servingEngineSpec.servicePort                                  | int    | `8000`                                                                      | Qwen serving engine service port.                         |
| llm.servingEngineSpec.strategy.type                                | string | `"Recreate"`                                                                | Avoids requiring a second GPU during model pod upgrades.  |
| migration.annotations                                              | object | `{}`                                                                        |                                                           |
| migration.backoffLimit                                             | int    | `3`                                                                         |                                                           |
| migration.enabled                                                  | bool   | `true`                                                                      |                                                           |
| migration.resources.limits.memory                                  | string | `"512Mi"`                                                                   |                                                           |
| migration.resources.requests.cpu                                   | string | `"100m"`                                                                    |                                                           |
| migration.resources.requests.memory                                | string | `"256Mi"`                                                                   |                                                           |
| migration.ttlSecondsAfterFinished                                  | int    | `300`                                                                       |                                                           |
| migration.waitForDatabase.connectionTimeoutSeconds                 | int    | `5`                                                                         | Per-attempt TCP connection timeout.                       |
| migration.waitForDatabase.enabled                                  | bool   | `true`                                                                      | Wait for PostgreSQL before starting migrations.           |
| migration.waitForDatabase.intervalSeconds                          | int    | `5`                                                                         | Delay between readiness attempts.                         |
| migration.waitForDatabase.timeoutSeconds                           | int    | `900`                                                                       | Overall readiness timeout for each Job attempt.           |
| nameOverride                                                       | string | `""`                                                                        |                                                           |
| partOfOverride                                                     | string | `""`                                                                        |                                                           |
| pdb.additionalLabels                                               | object | `{}`                                                                        |                                                           |
| pdb.annotations                                                    | object | `{}`                                                                        |                                                           |
| pdb.enabled                                                        | bool   | `true`                                                                      |                                                           |
| pdb.minAvailable                                                   | int    | `1`                                                                         |                                                           |
| postgresql.auth.database                                           | string | `"formbricks"`                                                              |                                                           |
| postgresql.auth.enablePostgresUser                                 | bool   | `true`                                                                       | Ignored by the bundled pgvector image; lets the AuthZed bootstrap fall back to `postgres` on a Bitnami-initialised server. |
| postgresql.auth.existingSecret                                     | string | `"formbricks-app-secrets"`                                                  |                                                           |
| postgresql.auth.secretKeys.adminPasswordKey                        | string | `"POSTGRES_ADMIN_PASSWORD"`                                                 |                                                           |
| postgresql.auth.secretKeys.userPasswordKey                         | string | `"POSTGRES_USER_PASSWORD"`                                                  |                                                           |
| postgresql.auth.usePasswordFiles                                   | bool   | `false`                                                                     | Keep disabled with a shared Secret. Password files mount all its keys on the database pod. |
| postgresql.auth.username                                           | string | `"formbricks"`                                                              |                                                           |
| postgresql.commonAnnotations                                       | object | `{"argocd.argoproj.io/sync-wave":"-2"}`                                   | Order bundled PostgreSQL before migration hooks in Argo.  |
| postgresql.enabled                                                 | bool   | `true`                                                                      |                                                           |
| postgresql.externalDatabaseUrl                                     | string | `""`                                                                        |                                                           |
| postgresql.fullnameOverride                                        | string | `"formbricks-postgresql"`                                                   |                                                           |
| postgresql.global.security.allowInsecureImages                     | bool   | `true`                                                                      |                                                           |
| postgresql.image.repository                                        | string | `"pgvector/pgvector"`                                                       |                                                           |
| postgresql.image.tag                                               | string | `"pg17"`                                                                    |                                                           |
| postgresql.primary.containerSecurityContext.enabled                | bool   | `true`                                                                      |                                                           |
| postgresql.primary.containerSecurityContext.readOnlyRootFilesystem | bool   | `false`                                                                     |                                                           |
| postgresql.primary.containerSecurityContext.runAsUser              | int    | `1001`                                                                      |                                                           |
| postgresql.primary.networkPolicy.enabled                           | bool   | `false`                                                                     |                                                           |
| postgresql.primary.persistence.enabled                             | bool   | `true`                                                                      |                                                           |
| postgresql.primary.persistence.size                                | string | `"10Gi"`                                                                    |                                                           |
| postgresql.primary.podSecurityContext.enabled                      | bool   | `true`                                                                      |                                                           |
| postgresql.primary.podSecurityContext.fsGroup                      | int    | `1001`                                                                      |                                                           |
| postgresql.primary.podSecurityContext.runAsUser                    | int    | `1001`                                                                      |                                                           |
| postgresql.primary.resources.limits.cpu                            | string | `"1"`                                                                       |                                                           |
| postgresql.primary.resources.limits.memory                         | string | `"1Gi"`                                                                     |                                                           |
| postgresql.primary.resources.requests.cpu                          | string | `"250m"`                                                                    |                                                           |
| postgresql.primary.resources.requests.memory                       | string | `"512Mi"`                                                                   |                                                           |
| rbac.enabled                                                       | bool   | `false`                                                                     |                                                           |
| rbac.serviceAccount.additionalLabels                               | object | `{}`                                                                        |                                                           |
| rbac.serviceAccount.annotations                                    | object | `{}`                                                                        |                                                           |
| rbac.serviceAccount.enabled                                        | bool   | `false`                                                                     |                                                           |
| rbac.serviceAccount.name                                           | string | `""`                                                                        |                                                           |
| redis.architecture                                                 | string | `"standalone"`                                                              |                                                           |
| redis.auth.enabled                                                 | bool   | `true`                                                                      |                                                           |
| redis.auth.existingSecret                                          | string | `"formbricks-app-secrets"`                                                  |                                                           |
| redis.auth.existingSecretPasswordKey                               | string | `"REDIS_PASSWORD"`                                                          |                                                           |
| redis.enabled                                                      | bool   | `true`                                                                      |                                                           |
| redis.externalRedisUrl                                             | string | `""`                                                                        |                                                           |
| redis.fullnameOverride                                             | string | `"formbricks-redis"`                                                        |                                                           |
| redis.image.digest                                                 | string | `"sha256:1789cb9924bde095461d6d1f4543deefa5929aaff7808a86f4b8f0f275a60b91"` |                                                           |
| redis.image.pullPolicy                                             | string | `"IfNotPresent"`                                                            |                                                           |
| redis.image.repository                                             | string | `"valkey/valkey"`                                                           |                                                           |
| redis.image.tag                                                    | string | `""`                                                                        |                                                           |
| redis.master.affinity                                              | object | `{}`                                                                        |                                                           |
| redis.master.containerSecurityContext                              | object | `{}`                                                                        |                                                           |
| redis.master.nodeSelector                                          | object | `{}`                                                                        |                                                           |
| redis.master.pdb.enabled                                           | bool   | `true`                                                                      |                                                           |
| redis.master.pdb.maxUnavailable                                    | int    | `0`                                                                         |                                                           |
| redis.master.pdb.minAvailable                                      | string | `""`                                                                        |                                                           |
| redis.master.persistence.accessModes[0]                            | string | `"ReadWriteOnce"`                                                           |                                                           |
| redis.master.persistence.enabled                                   | bool   | `true`                                                                      |                                                           |
| redis.master.persistence.size                                      | string | `"8Gi"`                                                                     |                                                           |
| redis.master.persistence.storageClass                              | string | `""`                                                                        |                                                           |
| redis.master.podAnnotations                                        | object | `{}`                                                                        |                                                           |
| redis.master.podSecurityContext                                    | object | `{}`                                                                        |                                                           |
| redis.master.resources.limits.cpu                                  | string | `"150m"`                                                                    |                                                           |
| redis.master.resources.limits.memory                               | string | `"192Mi"`                                                                   |                                                           |
| redis.master.resources.requests.cpu                                | string | `"100m"`                                                                    |                                                           |
| redis.master.resources.requests.memory                             | string | `"128Mi"`                                                                   |                                                           |
| redis.master.tolerations                                           | list   | `[]`                                                                        |                                                           |
| redis.master.topologySpreadConstraints                             | list   | `[]`                                                                        |                                                           |
| redis.networkPolicy.enabled                                        | bool   | `false`                                                                     |                                                           |
| secret.enabled                                                     | bool   | `true`                                                                      |                                                           |
| service.additionalLabels                                           | object | `{}`                                                                        |                                                           |
| service.annotations                                                | object | `{}`                                                                        |                                                           |
| service.enabled                                                    | bool   | `true`                                                                      |                                                           |
| service.ports                                                      | list   | `[]`                                                                        |                                                           |
| service.type                                                       | string | `"ClusterIP"`                                                               |                                                           |
| serviceMonitor.additionalLabels                                    | string | `nil`                                                                       |                                                           |
| serviceMonitor.annotations                                         | string | `nil`                                                                       |                                                           |
| serviceMonitor.enabled                                             | bool   | `true`                                                                      |                                                           |
| serviceMonitor.endpoints[0].interval                               | string | `"5s"`                                                                      |                                                           |
| serviceMonitor.endpoints[0].path                                   | string | `"/metrics"`                                                                |                                                           |
| serviceMonitor.endpoints[0].port                                   | string | `"metrics"`                                                                 |                                                           |
| taxonomy.autoConfigureHub                                          | bool   | `true`                                                                      | Inject taxonomy service env vars into Hub API when taxonomy is enabled. |
| taxonomy.enabled                                                   | bool   | `false`                                                                     | Deploy the optional standalone taxonomy service.          |
| taxonomy.env.UV_CACHE_DIR                                          | string | `"/tmp/uv-cache"`                                                           | Writable uv cache for older images running as non-root.   |
| taxonomy.envFrom                                                   | list   | `[]`                                                                          | Secret or ConfigMap sources for Taxonomy runtime environment variables. |
| taxonomy.heartbeatIntervalSeconds                                  | string | `"30"`                                                                      | Hub heartbeat interval; `0` intentionally disables heartbeats in supporting images. |
| taxonomy.hubClientMaxAttempts                                      | string | `"3"`                                                                       | Maximum idempotent Hub callback/fetch attempts.            |
| taxonomy.hubReaperIntervalSeconds                                  | string | `"60"`                                                                      | Interval between Hub stale-run reaper passes.             |
| taxonomy.hubStaleRunTimeoutSeconds                                 | string | `"1800"`                                                                    | Hub stale-run timeout; lower only with a callback-heartbeating taxonomy image. |
| taxonomy.image.repository                                          | string | `"ghcr.io/formbricks/taxonomy"`                                             | Taxonomy service image repository.                        |
| taxonomy.image.tag                                                 | string | `"0.2.0"`                                                                   | Taxonomy service image tag.                               |
| taxonomy.llm.baseUrl                                               | string | `""`                                                                        | Defaults to bundled vLLM router URL when `llm.enabled=true`; set for external LLMs. |
| taxonomy.llm.bedrock.region                                        | string | `""`                                                                        | AWS region for Bedrock; alternatively set `taxonomy.env.AWS_REGION`. |
| taxonomy.llm.bundledModelSpecName                                  | string | `""`                                                                        | Enabled bundled `modelSpec` used by Taxonomy; required when multiple bundled models are enabled. |
| taxonomy.llm.contextWindowTokens                                   | string | `""`                                                                        | Exact provider context window; required when taxonomy is enabled. |
| taxonomy.llm.existingSecret                                        | string | `""`                                                                        | Existing secret containing `TAXONOMY_LLM_API_KEY`.        |
| taxonomy.llm.labelMaxTokens                                        | string | `"4096"`                                                                    | Maximum cluster-label output tokens.                      |
| taxonomy.llm.maxAttempts                                           | string | `"4"`                                                                       | Maximum semantic validation/repair attempts.              |
| taxonomy.llm.model                                                 | string | `"qwen3-14b-awq"`                                                           | LLM model used by taxonomy labeling and tree generation.  |
| taxonomy.llm.provider                                              | string | `"openai-compatible"`                                                       | Runtime adapter: `openai-compatible`, `bedrock`, or `vertex-gemini`. |
| taxonomy.llm.providerMaxAttempts                                   | string | `"3"`                                                                       | Maximum timeout, 429, or 5xx provider attempts.            |
| taxonomy.llm.promptTokenReserve                                    | string | `"4096"`                                                                    | Context safety reserve for bounded prompts.               |
| taxonomy.llm.structuredOutputMode                                  | string | `"auto"`                                                                    | `auto`, `prompt-only`, `json-object`, or `json-schema`.    |
| taxonomy.llm.treeMaxTokens                                         | string | `"16384"`                                                                   | Maximum hierarchy output tokens.                          |
| taxonomy.llm.vertex.credentialsJson                                | string | `""`                                                                        | Inline Vertex service-account JSON used only when no existing secret is set. |
| taxonomy.llm.vertex.credentialsJsonSecretKey                       | string | `"TAXONOMY_GOOGLE_CLOUD_CREDENTIALS_JSON"`                                  | Secret key containing Vertex service-account JSON.        |
| taxonomy.llm.vertex.existingSecret                                 | string | `""`                                                                        | Existing secret containing Vertex service-account JSON.   |
| taxonomy.llm.vertex.location                                       | string | `""`                                                                        | Vertex AI location for Gemini taxonomy calls.             |
| taxonomy.llm.vertex.project                                        | string | `""`                                                                        | Google Cloud project for Gemini taxonomy calls.           |
| taxonomy.llm.vertex.thinkingBudget                                 | string | `"0"`                                                                       | Legacy Vertex thinking-token budget; used when thinkingLevel is unset.   |
| taxonomy.llm.vertex.thinkingLevel                                  | string | `""`                                                                        | Optional `minimal`, `low`, `medium`, or `high`; replaces thinkingBudget. Requires a taxonomy image supporting thinking levels. |
| taxonomy.maxClusters                                               | string | `"80"`                                                                      | Compatibility value; production Taxonomy images enforce 80 at startup. |
| taxonomy.podSecurityContext                                        | object | `{fsGroup: 65532, seccompProfile: {type: RuntimeDefault}}`                  | Default pod volume group and seccomp profile.             |
| taxonomy.runDeadlineSeconds                                        | string | `"900"`                                                                     | Total taxonomy run deadline.                              |
| taxonomy.securityContext                                           | object | `{runAsNonRoot: true, runAsUser: 65532, runAsGroup: 65532, readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}` | Default container hardening; read-only root mounts `/tmp`. |
| taxonomy.service.type                                              | string | `"ClusterIP"`                                                               | Internal taxonomy service type.                           |
| taxonomy.serviceAccount.additionalLabels                           | object | `{}`                                                                        | Extra labels on the created ServiceAccount; requires `create=true`. |
| taxonomy.serviceAccount.annotations                                | object | `{}`                                                                        | Annotations on the created ServiceAccount, e.g. `eks.amazonaws.com/role-arn`; requires `create=true`. |
| taxonomy.serviceAccount.automountServiceAccountToken               | bool   | `false`                                                                     | Mount a Kubernetes API token through the created ServiceAccount. |
| taxonomy.serviceAccount.create                                     | bool   | `false`                                                                     | Create a dedicated ServiceAccount for the taxonomy pod. |
| taxonomy.serviceAccount.name                                       | string | `""`                                                                        | ServiceAccount name; defaults to `<nameOverride or chart name>-taxonomy` (`formbricks-taxonomy`) when created. Empty with `create=false` uses the namespace default. |
| taxonomy.terminationGracePeriodSeconds                             | int    | `930`                                                                         | Recommended pod grace period for the default 900-second run deadline. |
