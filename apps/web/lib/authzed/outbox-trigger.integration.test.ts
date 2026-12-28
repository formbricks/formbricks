import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import {
  brandKitMigration,
  clearOutbox,
  dashboardMigration,
  mcpGrantMigration,
  migration,
  outboxRows,
  pageTeamLimitedMigration,
  seedOrganization,
  seedUser,
  surveyCollaboratorMigration,
  surveyMigration,
} from "./outbox-test-fixtures";

beforeEach(async () => {
  await resetDb();
});

describe("AuthZed projection outbox triggers", () => {
  test("the migration converges when applied repeatedly", async () => {
    for (let run = 0; run < 2; run++) {
      await prisma.$executeRawUnsafe(migration);
      await prisma.$executeRawUnsafe(surveyMigration);
      await prisma.$executeRawUnsafe(mcpGrantMigration);
      await prisma.$executeRawUnsafe(dashboardMigration);
      await prisma.$executeRawUnsafe(pageTeamLimitedMigration);
      await prisma.$executeRawUnsafe(brandKitMigration);
      await prisma.$executeRawUnsafe(surveyCollaboratorMigration);
    }

    const [catalog] = await prisma.$queryRaw<Array<{ indexes: bigint; triggers: bigint }>>`
      SELECT
        (SELECT COUNT(*) FROM pg_indexes
         WHERE tablename = 'AuthzedProjectionOutbox'
           AND indexname <> 'AuthzedProjectionOutbox_pkey') AS indexes,
        (SELECT COUNT(*) FROM pg_trigger
         WHERE tgname LIKE 'authzed_projection_%'
           AND NOT tgisinternal) AS triggers
    `;
    expect(Number(catalog?.indexes)).toBe(3);
    expect(Number(catalog?.triggers)).toBe(32);
  });

  test("does not classify an accepted invite as a revocation", async () => {
    const [user, organization] = await Promise.all([
      seedUser("accept@integration.test"),
      seedOrganization("Accept"),
    ]);
    await prisma.membership.create({
      data: { organizationId: organization.id, userId: user.id, accepted: false, role: "member" },
    });
    await clearOutbox();

    await prisma.membership.update({
      where: { userId_organizationId: { organizationId: organization.id, userId: user.id } },
      data: { accepted: true },
    });

    // The projected snapshot ignores `accepted` entirely, so this writes byte-identical relationships.
    expect(await outboxRows()).toEqual([
      {
        isRevocation: false,
        primaryId: organization.id,
        secondaryId: user.id,
        targetType: "membership",
      },
    ]);
  });

  test("classifies any role move as a revocation, promotions included", async () => {
    const [user, organization] = await Promise.all([
      seedUser("promote@integration.test"),
      seedOrganization("Promote"),
    ]);
    await prisma.membership.create({
      data: { organizationId: organization.id, userId: user.id, accepted: true, role: "member" },
    });
    await clearOutbox();

    await prisma.membership.update({
      where: { userId_organizationId: { organizationId: organization.id, userId: user.id } },
      data: { role: "owner" },
    });

    // Deny by default: a role move deletes the relation for the old role, and the permission ladder is
    // deliberately not encoded in SQL where nothing would catch it drifting from authzed/schema.zed.
    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: organization.id, secondaryId: user.id, targetType: "membership" },
    ]);
  });

  test("enqueues the abandoned pair as a revocation when a membership moves organization", async () => {
    const [user, from, to] = await Promise.all([
      seedUser("move@integration.test"),
      seedOrganization("Move from"),
      seedOrganization("Move to"),
    ]);
    await prisma.membership.create({
      data: { organizationId: from.id, userId: user.id, accepted: true, role: "member" },
    });
    await clearOutbox();

    await prisma.$executeRaw`
      UPDATE "Membership" SET "organizationId" = ${to.id}
      WHERE "userId" = ${user.id} AND "organizationId" = ${from.id}
    `;

    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: from.id, secondaryId: user.id, targetType: "membership" },
      { isRevocation: false, primaryId: to.id, secondaryId: user.id, targetType: "membership" },
    ]);
  });

  test("classifies reactivation as a grant and deactivation as a revocation", async () => {
    const user = await seedUser("toggle@integration.test", false);
    await clearOutbox();

    await prisma.user.update({ where: { id: user.id }, data: { isActive: true } });
    // Every relationship is deleted while a user is inactive, so the pre-state is empty by construction.
    expect(await outboxRows()).toEqual([
      { isRevocation: false, primaryId: user.id, secondaryId: null, targetType: "user" },
    ]);

    await clearOutbox();
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: user.id, secondaryId: null, targetType: "user" },
    ]);
  });

  test("classifies unarchiving a directory as a grant unless it also changes organization", async () => {
    const [organization, other] = await Promise.all([
      seedOrganization("Directory home"),
      seedOrganization("Directory elsewhere"),
    ]);
    const directory = await prisma.feedbackDirectory.create({
      data: { name: "Archived", organizationId: organization.id, isArchived: true },
    });
    await clearOutbox();

    await prisma.feedbackDirectory.update({ where: { id: directory.id }, data: { isArchived: false } });
    expect(await outboxRows()).toEqual([
      { isRevocation: false, primaryId: directory.id, secondaryId: null, targetType: "feedback_directory" },
    ]);

    await prisma.feedbackDirectory.update({ where: { id: directory.id }, data: { isArchived: true } });
    // Cleared AFTER the re-archive, not before: that setup step enqueues a revocation of its own, and
    // `outboxRows` sorts revocations first, so asserting on `.at(0)` would have read the setup row and
    // passed even with the organizationId clause deleted from the classifier.
    await clearOutbox();

    await prisma.feedbackDirectory.update({
      where: { id: directory.id },
      data: {
        isArchived: false,
        organizationId: other.id,
        knowledgeGraphId: (
          await prisma.knowledgeGraph.findFirstOrThrow({
            where: { organizationId: other.id, isDefault: true },
            select: { id: true },
          })
        ).id,
      },
    });

    // Reconciliation clears every previous parent before restoring the current one. Treat the move as
    // a revocation so the freshness guard remains active until that exact replacement is delivered.
    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: directory.id, secondaryId: null, targetType: "feedback_directory" },
    ]);
  });

  test("classifies an unmapped enum move as a revocation", async () => {
    const [user, organization] = await Promise.all([
      seedUser("team@integration.test"),
      seedOrganization("Team owner"),
    ]);
    const team = await prisma.team.create({ data: { name: "Team", organizationId: organization.id } });
    await prisma.teamUser.create({ data: { teamId: team.id, userId: user.id, role: "contributor" } });
    await clearOutbox();

    await prisma.teamUser.update({
      where: { teamId_userId: { teamId: team.id, userId: user.id } },
      data: { role: "admin" },
    });

    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: team.id, secondaryId: user.id, targetType: "team_membership" },
    ]);
  });

  test("classifies a delete as a revocation", async () => {
    const [user, organization] = await Promise.all([
      seedUser("delete@integration.test"),
      seedOrganization("Delete"),
    ]);
    await prisma.membership.create({
      data: { organizationId: organization.id, userId: user.id, accepted: true, role: "member" },
    });
    await clearOutbox();

    await prisma.membership.delete({
      where: { userId_organizationId: { organizationId: organization.id, userId: user.id } },
    });

    expect(await outboxRows()).toEqual([
      { isRevocation: true, primaryId: organization.id, secondaryId: user.id, targetType: "membership" },
    ]);
  });
});

describe("AuthZed projection outbox triggers: MCP grants (ENG-7153)", () => {
  const grantEvents = async () => (await outboxRows()).filter((row) => row.targetType === "mcp_grant");

  test("queues the grant on every selection change, and only a narrowing as a revocation", async () => {
    const [user, organization] = await Promise.all([
      seedUser("grant@integration.test"),
      seedOrganization("G"),
    ]);
    const [inside, outside] = await Promise.all(
      ["In", "Out"].map((name) =>
        prisma.workspace.create({ data: { name, organizationId: organization.id } })
      )
    );
    await prisma.oauthClient.create({ data: { clientId: "grant-client", redirectUris: [] } });
    const grant = await prisma.mcpGrant.create({
      data: { userId: user.id, clientId: "grant-client", access: "workspaces", permissions: {} },
    });
    await clearOutbox();

    await prisma.mcpGrantWorkspace.create({ data: { grantId: grant.id, workspaceId: inside.id } });
    expect(await grantEvents()).toEqual([
      { isRevocation: false, primaryId: grant.id, secondaryId: null, targetType: "mcp_grant" },
    ]);

    await clearOutbox();
    await prisma.mcpGrantWorkspace.create({ data: { grantId: grant.id, workspaceId: outside.id } });
    await prisma.workspace.delete({ where: { id: outside.id } });
    // The cascade from a deleted workspace queues the grant like any delete.
    expect((await grantEvents()).at(0)).toEqual({
      isRevocation: true,
      primaryId: grant.id,
      secondaryId: null,
      targetType: "mcp_grant",
    });

    await clearOutbox();
    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { access: "all" } });
    expect(await grantEvents()).toEqual([
      { isRevocation: true, primaryId: grant.id, secondaryId: null, targetType: "mcp_grant" },
    ]);

    await clearOutbox();
    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { permissions: { surveys: "read" } } });
    expect(await grantEvents()).toEqual([]);
  });

  test("queues nothing for a grant that has All access before and after, so deleting its user doesn't", async () => {
    const user = await seedUser("all-access@integration.test");
    await prisma.oauthClient.create({ data: { clientId: "all-access-client", redirectUris: [] } });
    const grant = await prisma.mcpGrant.create({
      data: { userId: user.id, clientId: "all-access-client", access: "all", permissions: {} },
    });
    await clearOutbox();

    // A rewrite of `access` to the same value, and the cascade a deleted user or client brings.
    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { access: "all" } });
    await prisma.user.delete({ where: { id: user.id } });
    expect(await grantEvents()).toEqual([]);

    // A grant that selects (No workspaces here: no selection rows) queues its delete, as it may hold
    // relationships that must go.
    const other = await seedUser("selecting@integration.test");
    const selecting = await prisma.mcpGrant.create({
      data: { userId: other.id, clientId: "all-access-client", access: "organizations", permissions: {} },
    });
    await clearOutbox();
    await prisma.oauthClient.delete({ where: { clientId: "all-access-client" } });
    expect(await grantEvents()).toEqual([
      { isRevocation: true, primaryId: selecting.id, secondaryId: null, targetType: "mcp_grant" },
    ]);
  });

  test("queues a change between All access and a selection, in either direction", async () => {
    const user = await seedUser("switch@integration.test");
    await prisma.oauthClient.create({ data: { clientId: "switch-client", redirectUris: [] } });
    const grant = await prisma.mcpGrant.create({
      data: { userId: user.id, clientId: "switch-client", access: "all", permissions: {} },
    });
    await clearOutbox();

    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { access: "workspaces" } });
    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { access: "organizations" } });
    await prisma.mcpGrant.update({ where: { id: grant.id }, data: { access: "all" } });
    expect((await grantEvents()).map(({ primaryId }) => primaryId)).toEqual([grant.id, grant.id, grant.id]);
  });
});

describe("AuthZed projection outbox indexes", () => {
  test("keeps every hot-path index off the retained delivery history", async () => {
    const indexes = await prisma.$queryRaw<ReadonlyArray<{ indexdef: string; indexname: string }>>`
      SELECT "indexname", "indexdef" FROM pg_indexes
      WHERE "tablename" = 'AuthzedProjectionOutbox' AND "indexname" <> 'AuthzedProjectionOutbox_pkey'
      ORDER BY "indexname"
    `;

    expect(indexes.map(({ indexname }) => indexname)).toEqual([
      "AuthzedProjectionOutbox_claim_idx",
      "AuthzedProjectionOutbox_processed_idx",
      "AuthzedProjectionOutbox_undelivered_idx",
    ]);
    for (const { indexdef } of indexes) {
      expect(indexdef).toMatch(/WHERE /);
    }
  });

  test("serves the claim in index order rather than sorting the backlog", async () => {
    // Seeded and analyzed on purpose: on an empty table the planner prefers a sequential scan whatever
    // indexes exist, so asserting the plan without a backlog and real statistics measures nothing.
    await prisma.$executeRaw`
      INSERT INTO "AuthzedProjectionOutbox"
        ("id", "targetType", "primaryId", "isRevocation", "createdAt", "updatedAt")
      SELECT
        'plan-' || generated::text, 'membership', 'organization-id', generated % 2 = 0,
        NOW() - (generated * INTERVAL '1 second'), NOW()
      FROM generate_series(1, 2000) AS generated
    `;
    await prisma.$executeRawUnsafe('ANALYZE "AuthzedProjectionOutbox";');

    const plan = await prisma.$queryRaw<ReadonlyArray<{ "QUERY PLAN": string }>>`
      EXPLAIN SELECT "id" FROM "AuthzedProjectionOutbox"
      WHERE "processedAt" IS NULL AND "deadLetteredAt" IS NULL AND "availableAt" <= NOW()
        AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= NOW())
      ORDER BY "isRevocation" DESC, "createdAt" ASC
      LIMIT 200
    `;
    const rendered = plan.map((line) => line["QUERY PLAN"]).join("\n");

    expect(rendered).toContain("AuthzedProjectionOutbox_claim_idx");
    expect(rendered).not.toContain("Sort");
  });
});
