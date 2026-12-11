# Organization AI policy for Taxonomy

With `taxonomy.enabled` and `taxonomy.autoConfigureHub`, the chart connects the Hub worker to Formbricks'
versioned `/api/v1/hub/taxonomy-policy` endpoint. It supplies a separate shared callback token to the web
app and worker, and retains a generated token in its own managed secret across upgrades. Existing
`taxonomy.auth.existingSecret` installations need no new key: their service/internal tokens stay separate.
To supply an operator-managed callback token, set `taxonomy.organizationPolicy.existingSecret` and
`taxonomy.organizationPolicy.tokenKey` (default `TAXONOMY_ORGANIZATION_POLICY_TOKEN`). Both services
reference that same secret/key. A live Helm render checks the key when the secret is present; an offline
`helm template` cannot inspect cluster secrets, so validate externally managed secrets before rollout.

When automatic configuration is off or Hub is external, configure `TAXONOMY_ORGANIZATION_POLICY_TOKEN`
on both services and `TAXONOMY_ORGANIZATION_POLICY_URL` on Hub. The URL must reach the owning Formbricks
instance, which reads current organization opt-in and Topic entitlement without a cache. Missing policy
configuration prevents the upgraded worker from starting. Deploy the Formbricks endpoint and credential
before upgrading Hub; verify both opted-in and opted-out datasets. Policy outages pause existing jobs
without spending compute; graph context sync failures remain independent.

The automatic callback URL includes `deployment.env.BASE_PATH` when it is a literal string. Set
`hub.worker.env.TAXONOMY_ORGANIZATION_POLICY_URL` to provide an explicit URL, including when `BASE_PATH`
comes from `valueFrom`. The worker-specific setting takes precedence over `hub.env`. With automatic
configuration enabled, the chart owns the callback token in both containers; a `deployment.env` token
entry cannot replace the shared secret reference.
