# Migration certificate mounts

Mount database trust certificates explicitly for each database client. Web mounts
remain separate from migration mounts, and migration containers keep their existing
writable-root behavior.

```yaml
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

These settings cover the migration Job's readiness and migration containers, plus
Hub's `wait-for-formbricks-migration` init container. That init container reads the
application database to check migration markers when the completed Job is gone.
Its Pod combines these volumes with `hub.extraVolumes`; use distinct volume names.
No migration volumes are added to Hub when its Formbricks wait is disabled.

Configure the matching web mounts through `deployment.extraVolumes` and
`deployment.extraVolumeMounts`. For verified PostgreSQL TLS, use
`sslmode=verify-full&sslrootcert=/etc/database-ca/ca.pem` in the database URL and
`NODE_EXTRA_CA_CERTS` / `PGSSLROOTCERT` where the client requires them.
Create the ConfigMap before starting database clients. Store private client keys
in Secrets if mutual TLS is used; a root CA certificate itself is public.

The empty default lists leave existing chart renders unchanged. The application image
and migration commands are unchanged; normal upgrade hooks still run when enabled.
