# Custom certificate authorities for migrations

The web Deployment and migration Job need the same database trust configuration.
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

If you set a separate `MIGRATE_DATABASE_URL` for the same private CA, add both
parameters there too. The Job uses `MIGRATE_DATABASE_URL` when set.

The migration runner uses `sslrootcert` to pass the mounted CA to the Prisma
schema engine. Keep `NODE_EXTRA_CA_CERTS` for Node processes.

With a ConfigMap named `database-ca` containing `ca.pem`, use these Helm values:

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
  migration:
    waitForFormbricksMigration:
      extraVolumeMounts:
        - name: database-ca
          mountPath: /etc/database-ca
          readOnly: true
```

The Hub wait container uses the app's `DATABASE_URL` to check migration markers
after the migration Job is removed. Its separate mount lets it read the same CA.
For Hub's own database connection, use the credentials and TLS settings in its
own Secret via `hub.existingSecret` if it needs different settings from Formbricks.

Apply the ConfigMap before the migration Job starts. Explicit permission-preparation
Jobs outside Helm must also mount the CA, set `NODE_EXTRA_CA_CERTS` to its path,
and use `sslmode=verify-full` and `sslrootcert=/etc/database-ca/ca.pem` in the
database URL they connect with.
