import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * ENG-7746 — grant the new `organization:write` scope on `oauthResource` rows that already exist.
 *
 * ENG-7479 (20261123130000) made `organization` a read-only family; the contact directory write tools
 * (create, rename, archive and restore a contact directory) give it its first write scope. The same repair
 * as its predecessors, for the same reason: the plugin seeds with `resourceSeedMode: "insertOnly"`, so an
 * upgraded instance keeps its old `allowedScopes`, and `resolveResourcePolicy` intersects every authorize
 * request against it — a client asking for `organization:write` would be silently granted less, and one
 * asking only for it would get `invalid_scope`.
 *
 * `organization:read` is listed too, so an instance that somehow missed 20261123130000 ends up whole; it
 * is appended only where missing.
 *
 * Same SQL shape as its predecessors: appends only what is missing (idempotent, order-preserving), matches
 * MCP resource identifiers by shape rather than re-deriving them from `WEBAPP_URL`, one statement over a
 * table that holds one row per deployment, and a NULL `allowedScopes` is left alone.
 *
 * No-op on a fresh database: with no `oauthResource` rows the plugin seeds the full current list at boot.
 */

const ORGANIZATION_SCOPES = ["organization:read", "organization:write"] as const;

export const grantOrganizationWriteScope: MigrationScript = {
  type: "data",
  id: "lkps828cti8dta7kyyf2hu18",
  name: "20261203150000_grant_organization_write_scope",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const scopes = [...ORGANIZATION_SCOPES];

    const updated = await migrationTx.$executeRaw`
      UPDATE "oauthResource"
      SET "allowedScopes" = "allowedScopes" || ARRAY(
            SELECT missing
            FROM unnest(${scopes}::TEXT[]) AS missing
            WHERE NOT (missing = ANY("allowedScopes"))
          ),
          "updatedAt" = NOW()
      WHERE "identifier" LIKE '%/api/mcp'
        AND NOT ("allowedScopes" @> ${scopes}::TEXT[])
    `;

    // Migration progress, matching the sibling data migrations. `no-console` is not enabled for this
    // package (see its eslint.config.mjs), so no disable directive is needed.
    console.log(
      `ENG-7746 organization write scope grant: ${JSON.stringify({ resourcesUpdated: Number(updated) })}`
    );
  },
};
