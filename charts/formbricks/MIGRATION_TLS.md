# Custom certificate authorities for migrations

In maintenance mode, the web Deployment and migration Job need the same database trust configuration.
The Job reads `deployment.env`, but its writable filesystem and mounts are configured
separately from the web container. Set `migration.extraVolumes` and
`migration.extraVolumeMounts` to mount a custom CA for database readiness,
migrations, and the AuthZed initialization hook that prepares or checks permissions.
They default to no additional mounts.

For an external PostgreSQL server with a private CA, set `sslmode=verify-full`
and `sslrootcert=/etc/database-ca/ca.pem` on the app database URL. Use your
database credentials and the hostname on the server certificate.

```text
postgresql://formbricks@postgres.example.com:5432/formbricks?sslmode=verify-full&sslrootcert=/etc/database-ca/ca.pem
```

Set the URL where the chart gets `DATABASE_URL`.

- With `secret.enabled=true` and `postgresql.enabled=false`, set `postgresql.externalDatabaseUrl`.
- With `secret.enabled=false`, set `DATABASE_URL` in the Secret or external secret source you manage.
- With bundled PostgreSQL and `secret.enabled=true`, Helm builds the URL without these TLS parameters.

If `deployment.env.DATABASE_URL` is set, update the URL it supplies as well. It
overrides the app Secret value for Formbricks and its migration Job. Hub
migrations read the URL from the Hub Secret. Update any separate `DATABASE_URL`
overrides in `hub.env` or `hub.worker.env` when they use the same database.

If you set a separate `MIGRATE_DATABASE_URL` for the same private CA, add both
parameters there too. The Job uses `MIGRATE_DATABASE_URL` when set.

The migration runner uses `sslrootcert` to pass the mounted CA to the Prisma
schema engine. Keep `NODE_EXTRA_CA_CERTS` for Node processes.

If Formbricks and Hub share the database URL, use these Helm values with a
ConfigMap named `database-ca` containing `ca.pem`.

```yaml
deployment:
  env:
    NODE_EXTRA_CA_CERTS: /etc/database-ca/ca.pem
  extraVolumes:
    - name: database-ca
      configMap:
        name: database-ca
  extraVolumeMounts:
    - name: database-ca
      mountPath: /etc/database-ca
      readOnly: true
migration:
  extraVolumes:
    - name: database-ca
      configMap:
        name: database-ca
  extraVolumeMounts:
    - name: database-ca
      mountPath: /etc/database-ca
      readOnly: true
hub:
  extraVolumes:
    - name: database-ca
      configMap:
        name: database-ca
  extraVolumeMounts:
    - name: database-ca
      mountPath: /etc/database-ca
      readOnly: true
  migration:
    extraVolumeMounts:
      - name: database-ca
        mountPath: /etc/database-ca
        readOnly: true
    waitForFormbricksMigration:
      extraVolumeMounts:
        - name: database-ca
          mountPath: /etc/database-ca
          readOnly: true
```

The Hub wait container uses the app's `DATABASE_URL` to check migration markers
after the migration Job is removed. Keep its mount even if Hub uses a separate
database URL via `hub.existingSecret`. Set `hub.extraVolumeMounts` and
`hub.migration.extraVolumeMounts` to match the CA path in Hub's own URL.

## Before upgrading

If the upgrade adds CA mounts to an existing Formbricks migration Job, let the
Job finish. Wait for TTL cleanup or remove the completed Job before upgrading.
Helm cannot patch its Pod template to add the mounts.

Apply the ConfigMap before the migration Job starts. On a Helm upgrade, the
AuthZed initialization hook reads the app Secret and the Hub migration hook
reads the Hub Secret before Helm updates those resources. Stage each changed
URL that the hooks read from Secrets before running `helm upgrade`, including a
separate `MIGRATE_DATABASE_URL` in the app Secret if configured. For the
chart-managed app Secret with external PostgreSQL, also set
`postgresql.externalDatabaseUrl` to the verified app URL. If existing Pods can
restart during the change, roll out their CA mounts while the old connection
still works and before changing the URL.

Argo CD applies the chart-managed app Secret before its sync hooks. If an external
Secret supplies the URL, ensure it has synced first.

If an embedding backfill Job is using the old URL, let it finish before switching
the URL, or stop it deliberately and account for the work it already enqueued.
Retire that Job before launching another run. Job volume mounts are immutable,
so set `hub.embeddingBackfill.extraVolumeMounts` to the CA mount from
`hub.extraVolumes` for the next run. Use a distinct `hub.embeddingBackfill.runId`
of at most 20 characters after lowercasing and replacing runs outside `a-z`,
`0-9`, and `-` with a hyphen. Compare the rendered Job name with existing Jobs. The
new ID starts a separate run. You can also run the backfill manually from a Hub
worker that already has the CA mounted.

Permission-preparation Jobs outside Helm must mount the CA, set `NODE_EXTRA_CA_CERTS` to its path,
and use `sslmode=verify-full` and `sslrootcert=/etc/database-ca/ca.pem` in the
database URL they connect with.

## If you roll back

Use a chart revision that mounts the CA wherever the current database URLs
refer to it. If the older chart cannot mount that CA, restore working, verified
URLs in the app and Hub Secrets before starting Pods on that revision. A Helm
rollback leaves independently managed Secrets in place. Check that the
previous endpoints and trust settings are still usable before restoring them.
Migrations that have already committed remain applied.
