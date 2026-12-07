import type { MigrationScript } from "../../src/scripts/migration-runner";

/**
 * Formbricks branding moves from the workspace to the organization (20261204100000). An organization shows
 * the badge on link surveys only if every one of its workspaces did, and the same for in-app surveys: a
 * workspace that had removed the badge keeps it removed, so no survey starts showing it after the upgrade.
 *
 * Only organizations with a workspace that hid the badge change; the rest keep the column default (shown).
 * Idempotent: it only ever turns the badge off, from the workspace columns, which the new release no longer
 * writes. One statement inside the runner's transaction; no-op on a fresh database.
 */
export const backfillOrganizationBranding: MigrationScript = {
  type: "data",
  id: "p4wq0b7zv3n9k2xg8m5c1ud6",
  name: "20261204100001_backfill_organization_branding",
  run: async ({ tx }) => {
    const migrationTx = tx as unknown as {
      $executeRaw: (query: TemplateStringsArray, ...values: readonly unknown[]) => Promise<number>;
    };

    const updated = await migrationTx.$executeRaw`
      UPDATE "Organization" o
      SET "linkSurveyBranding" = o."linkSurveyBranding" AND w."linkSurveyBranding",
          "inAppSurveyBranding" = o."inAppSurveyBranding" AND w."inAppSurveyBranding"
      FROM (
        SELECT "organizationId",
          bool_and("linkSurveyBranding") AS "linkSurveyBranding",
          bool_and("inAppSurveyBranding") AS "inAppSurveyBranding"
        FROM "Workspace"
        GROUP BY "organizationId"
        HAVING NOT bool_and("linkSurveyBranding") OR NOT bool_and("inAppSurveyBranding")
      ) w
      WHERE o."id" = w."organizationId"
    `;

    console.log(
      `Organization branding backfill: ${JSON.stringify({ organizationsUpdated: Number(updated) })}`
    );
  },
};
