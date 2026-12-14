# Custom certificate authorities for migrations

The web Deployment and migration Job need the same database trust configuration.
The Job reads `deployment.env`, but its writable filesystem and mounts are configured
separately from the web container. Set `migration.extraVolumes` and
`migration.extraVolumeMounts` to mount a custom CA for both database readiness and
migrations. They default to no additional mounts.

For example, with a ConfigMap named `database-ca` containing `ca.pem`:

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
Jobs outside Helm must mount the CA and set the same environment variable too.
Keep TLS verification enabled in the database URL. These mounts do not change the
Job's security context or make its root filesystem read-only.
