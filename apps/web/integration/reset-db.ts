import { prisma } from "@formbricks/database";
import { assertTestDatabaseName } from "./test-database";

/**
 * Reset the test database between integration tests (ENG-1054 harness).
 *
 * Truncating the top-level entities with CASCADE clears all their dependents in one statement:
 *  - `User`         → Account, Session, Membership, Invite, TwoFactor (all `onDelete: Cascade`)
 *  - `Organization` → Membership, OrganizationBilling, Project/Workspace, Team, … (org-owned data)
 *  - `Team`         → TeamUser, WorkspaceTeam, …
 *
 * A `User`-only CASCADE would NOT clear `Organization`/`Team` (they aren't FK children of User), so
 * the SSO-provisioning and account-deletion flows — which create orgs/teams — would bleed rows across
 * tests. Keep this the single source of truth for test isolation.
 *
 * INVARIANT: this relies on every table a flow writes being FK-cascade-reachable from one of these
 * three roots. A future flow that writes a non-descendant table (or one with `onDelete: SetNull` /
 * `Restrict`) must be added here, or its rows will bleed across tests.
 *
 * `AuthzedProjectionOutbox` is the first table to hit that invariant. It has no foreign keys at all —
 * the durable projection queue records identifiers by value so a row survives the deletion it
 * describes — so nothing above cascades to it, and database triggers write to it on every mutation
 * the three roots cascade through.
 *
 * `oauthResource` is the second: the OAuth resource registry is instance-level rather than tenant-level,
 * so it hangs off none of the three roots. Its CASCADE also clears `oauthClientResource`, whose
 * `resourceId` references it. Without this, a second test seeding the same resource identifier fails the
 * unique constraint rather than starting clean (ENG-2862).
 *
 * `DeletionCleanup` is the third, for the same reason as the outbox: it names deleted rows by value, so
 * it has no foreign keys (ENG-3612).
 *
 * `InstanceSetup` (ENG-7313) is instance-level and has no foreign keys, so it must be listed too: a leaked
 * marker would make every later test see an already-set-up instance. `InstanceSetupToken` (ENG-7531) likewise.
 */
let checkedDatabase = false;

/**
 * The guard reads the name the connection actually landed on, not the URL: `current_database()` cannot
 * be fooled by a URL the client rewrote or a fallback it took. Checked once per test file (modules are
 * isolated per file), so it costs one query per file, not one per test.
 */
const assertConnectedToTestDatabase = async (): Promise<void> => {
  if (checkedDatabase) return;
  const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assertTestDatabaseName(row?.name, "truncate the integration database");
  checkedDatabase = true;
};

export const resetDb = async (): Promise<unknown> => {
  await assertConnectedToTestDatabase();
  return prisma.$executeRawUnsafe(
    'TRUNCATE "User", "Organization", "Team", "AuthzedProjectionOutbox", "AuthzedProjectionScopeState", "oauthResource", "DeletionCleanup", "InstanceSetup", "InstanceSetupToken", "TaxonomyContextDeliveryCursor" RESTART IDENTITY CASCADE;'
  );
};
