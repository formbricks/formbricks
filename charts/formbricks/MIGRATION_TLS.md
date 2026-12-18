# Custom certificate authorities for migrations

The web Deployment and migration Job need the same database trust configuration.
The Job reads `deployment.env`, but its writable filesystem and mounts are configured
separately from the web container. Set `migration.extraVolumes` and
`migration.extraVolumeMounts` to mount a custom CA for both database readiness and
migrations. They default to no additional mounts.

In the Secret that supplies `DATABASE_URL`, set `sslmode=verify-full` and
`sslrootcert=/etc/database-ca/ca.pem` on the connection URL. If you set
`MIGRATE_DATABASE_URL`, add both parameters to that URL too. The Job uses
`MIGRATE_DATABASE_URL` when set. For example, the URL uses this form (with your
database credentials and the hostname on the server certificate):

```text
postgresql://formbricks@postgres.example.com:5432/formbricks?sslmode=verify-full&sslrootcert=/etc/database-ca/ca.pem
```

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
```

Apply the ConfigMap before the migration Job starts. Explicit permission-preparation
Jobs outside Helm must also mount the CA, set `NODE_EXTRA_CA_CERTS` to its path,
and use `sslmode=verify-full` and `sslrootcert=/etc/database-ca/ca.pem` in the
database URL they connect with.
