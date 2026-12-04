import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * ENG-7746 — grant `organization:write` to OAuth clients registered before that scope existed.
 *
 * The companion to 20261203150000, one table over, as 20261203140001 was for `audience:write`:
 * `/authorize` validates a request as a subset of the scopes a client REGISTERED with, and every
 * spec-following MCP client asks for what the protected-resource metadata advertises — which now
 * includes `organization:write`. Without this, every integration registered before today gets
 * `invalid_scope` as its connection re-authorizes. The scope is advertised in the same release as this
 * migration.
 *
 * **Mirrors what the client already holds.** `organization:write` goes to a client holding any MCP
 * `:write` resource scope, so a client that registered read-only stays read-only. A client holding no MCP
 * write scope is not touched.
 *
 * **Registration is a ceiling, not a grant.** A token still carries only what the user approves, the
 * provider re-prompts whenever the stored consent does not cover the request, and an existing grant keeps
 * Contact directories at the level it holds (Read at most): an agent gains Write only after the user
 * raises it on the consent screen or on Authorized apps, and only on a grant that selects whole
 * organizations (ADR 0042).
 *
 * **Except a `skipConsent` client, which is excluded:** the provider issues such a client a code before
 * any consent check, so widening its registration would hand out contact directory writes with no prompt.
 * `clientCredentialsScopes` is left alone; that grant refuses user-delegated scopes in any case.
 *
 * One idempotent statement over a small table (one row per registered integration), run inside the
 * runner's transaction. No-op on a fresh database.
 */

/** Frozen as of this migration: the MCP write scopes before `organization:write` existed. */
const MCP_WRITE_SCOPES = [
  "surveys:write",
  "workflows:write",
  "feedbackRecords:write",
  "responses:write",
  "dashboards:write",
  "audience:write",
] as const;

export const grantOrganizationWriteScopeToClients: MigrationScript = {
  type: "data",
  id: "wp6bdbyfwmozcna2bgqmvztb",
  name: "20261203150001_grant_organization_write_scope_to_clients",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const writeScopes = [...MCP_WRITE_SCOPES];

    const organizationWriteAdded = await migrationTx.$executeRaw`
      UPDATE "oauthClient"
      SET "scopes" = "scopes" || ARRAY['organization:write']::TEXT[],
          "updatedAt" = NOW()
      WHERE "scopes" && ${writeScopes}::TEXT[]
        AND NOT ('organization:write' = ANY("scopes"))
        AND "skipConsent" IS NOT TRUE
    `;

    // Migration progress, matching the sibling data migrations. `no-console` is not enabled for this
    // package (see its eslint.config.mjs), so no disable directive is needed.
    console.log(
      `ENG-7746 client organization write scope grant: ${JSON.stringify({ organizationWriteAdded: Number(organizationWriteAdded) })}`
    );
  },
};
