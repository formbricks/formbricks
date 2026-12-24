import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "@formbricks/database";

export const readMigration = (name: string): string =>
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      `../../../../packages/database/migration/${name}/migration.sql`
    ),
    "utf8"
  );

export const migration = readMigration("20260818120000_add_authzed_projection_outbox");
// Re-declares both trigger functions with the survey case (ENG-3282). Replaying the outbox migration
// alone would roll them back to the pre-survey classifier, so the convergence test replays both.
export const surveyMigration = readMigration("20261002120002_add_survey_projection_trigger");
// ENG-7153: the three MCP grant triggers, on the functions above unchanged.
export const mcpGrantMigration = readMigration("20261112140000_add_mcp_grant_projection_trigger");
// ADR-0060: the seven dashboard, page and team-limit triggers, and the functions re-declared again.
export const dashboardMigration = readMigration("20261123120001_dashboard_access_control_projection");
// P-ENG-110: the page `teamLimited` trigger, and the function re-declared once more. Replayed after the
// dashboard migration, or the replay would roll the function back to the classifier without it.
export const pageTeamLimitedMigration = readMigration("20261126120000_add_dashboard_page_team_limited");
// ADR-0068: the three brand kit triggers, and the function re-declared once more (kit deletes, and
// removing a selected workspace). Replayed last for the same reason.
export const brandKitMigration = readMigration("20261201140000_brand_kit_projection");

// ADR-0113, ADR-0114: the collaborator tables, their two outbox triggers, the route triggers, and both
// functions re-declared with the collaborator cases. Replayed last for the same reason.
export const surveyCollaboratorMigration = readMigration("20261223100000_add_survey_collaborators");

/**
 * The durable outbox against a real PostgreSQL (ENG-2408).
 *
 * Three things in this feature are implemented in SQL and are therefore invisible to a unit test: the
 * trigger's grant/revocation classifier, the backoff and dead-letter arithmetic in the failure
 * release, and whether the indexes are actually the partial ones the hot paths need. The
 * string-matching contract test next door can see that the SQL *says* something; only this can see
 * that it *does* it.
 *
 * The classifier is the load-bearing one. `isRevocation` has a single reader — the fail-closed
 * freshness guard — and a guard armed by a pure grant denies every enforced authorization check in
 * the deployment, so a mass invite acceptance would be an outage. The transition table below is the
 * evidence that it is not.
 */

type TOutboxRow = Readonly<{
  isRevocation: boolean;
  primaryId: string;
  secondaryId: string | null;
  targetType: string;
}>;

export const outboxRows = (): Promise<ReadonlyArray<TOutboxRow>> =>
  prisma.$queryRaw<TOutboxRow[]>`
    SELECT "targetType", "primaryId", "secondaryId", "isRevocation"
    FROM "AuthzedProjectionOutbox"
    ORDER BY "isRevocation" DESC, "createdAt" ASC
  `;

/** Source setup fires the triggers too, so clear what it produced before the mutation under test. */
export const clearOutbox = (): Promise<unknown> =>
  prisma.$executeRawUnsafe('TRUNCATE "AuthzedProjectionOutbox";');

export const seedUser = (email: string, isActive = true) =>
  prisma.user.create({ data: { email, name: email, isActive } });

export const seedOrganization = (name: string) => prisma.organization.create({ data: { name } });
