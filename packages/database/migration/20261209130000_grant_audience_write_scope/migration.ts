import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * ENG-7746 — grant the new `audience:write` scope on `oauthResource` rows that already exist.
 *
 * ENG-7151 (20261112130000) made `audience` a read-only family; the contact write tools give it a write
 * scope. The same repair as its predecessors, for the same reason: the plugin seeds with
 * `resourceSeedMode: "insertOnly"`, so an upgraded instance keeps its old `allowedScopes`, and
 * `resolveResourcePolicy` intersects every authorize request against it — a client asking for
 * `audience:write` would be silently granted less, and one asking only for it would get `invalid_scope`.
 *
 * `audience:read` is listed too, so an instance that somehow missed 20261112130000 ends up whole; it is
 * appended only where missing.
 *
 * Same SQL shape as its predecessors: appends only what is missing (idempotent, order-preserving), matches
 * MCP resource identifiers by shape rather than re-deriving them from `WEBAPP_URL`, one statement over a
 * table that holds one row per deployment, and a NULL `allowedScopes` is left alone.
 *
 * No-op on a fresh database: with no `oauthResource` rows the plugin seeds the full current list at boot.
 */

const AUDIENCE_SCOPES = ["audience:read", "audience:write"] as const;

export const grantAudienceWriteScope: MigrationScript = {
  type: "data",
  id: "i2f2w4att5srqh6tewzofcj0",
  name: "20261209130000_grant_audience_write_scope",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const scopes = [...AUDIENCE_SCOPES];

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
      `ENG-7746 audience write scope grant: ${JSON.stringify({ resourcesUpdated: Number(updated) })}`
    );
  },
};
