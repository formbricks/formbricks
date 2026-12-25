import { beforeEach, expect } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import type { TAuthorizationActor } from "@/lib/authorization";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";

/**
 * ADR-0068 against a real PostgreSQL and SpiceDB: kit and availability writes (and the brand kit triggers
 * that give a new workspace its kit) → outbox → projector → graph → the server checks later tickets call.
 */

export const client = () => getAuthzedClient();

export const drain = async (): Promise<void> => {
  const result = await drainAuthzedOutbox();
  expect(result).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });
};

/** What the writes since the last drain queued, as `targetType:grant|revocation`, sorted. */
export const queued = async (): Promise<ReadonlyArray<string>> =>
  (
    await prisma.authzedProjectionOutbox.findMany({
      where: { processedAt: null },
      select: { isRevocation: true, targetType: true },
    })
  )
    .map(({ isRevocation, targetType }) => `${targetType}:${isRevocation ? "revocation" : "grant"}`)
    .sort();

export const kitRelations = async (brandKitId: string): Promise<ReadonlyArray<string>> =>
  (
    await client().readRelationships({
      filter: { resourceId: brandKitId, resourceType: "brand_kit" },
      limit: 100,
    })
  ).relationships
    .map(({ relation, subject }) => `${relation}@${subject.objectType}:${subject.objectId}`)
    .sort();

const user = (id: string): TAuthorizationActor => ({ type: "user", id });

export const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Brand Kit Org" } });
  // The brand kit triggers give each new workspace a fresh kit, available only there (ADR-0067).
  const workspace = async (name: string) =>
    prisma.workspace.create({
      data: { name, organizationId: organization.id },
      select: { defaultBrandKitId: true, id: true },
    });
  const main = await workspace("Main");
  const other = await workspace("Other");

  const member = async (label: string, role: "manager" | "member" | "owner") => {
    const created = await prisma.user.create({
      data: { email: `${label}@brand-kit-authorization.test`, name: label },
    });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role, userId: created.id },
    });
    return created.id;
  };
  const teamOnMain = async (userId: string, permission: "manage" | "read" | "readWrite") => {
    const team = await prisma.team.create({
      data: { name: `Team ${permission}`, organizationId: organization.id },
    });
    await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId } });
    await prisma.workspaceTeam.create({ data: { permission, teamId: team.id, workspaceId: main.id } });
  };

  const owner = await member("owner", "owner");
  const manager = await member("manager", "manager");
  const manageMember = await member("manage-member", "member");
  const writeMember = await member("write-member", "member");
  const reader = await member("reader", "member");
  await teamOnMain(manageMember, "manage");
  await teamOnMain(writeMember, "readWrite");
  await teamOnMain(reader, "read");

  const apiKey = await prisma.apiKey.create({
    data: { hashedKey: "brand-kit-authorization-hash", label: "key", organizationId: organization.id },
  });
  await prisma.apiKeyWorkspace.create({
    data: { apiKeyId: apiKey.id, permission: "write", workspaceId: main.id },
  });

  const everywhere = await prisma.brandKit.create({
    data: { availability: "all", name: "Everywhere", organizationId: organization.id },
  });
  await drain();

  return {
    apiKey: { type: "apiKey", id: apiKey.id } as TAuthorizationActor,
    everywhere: everywhere.id,
    main,
    mainKit: main.defaultBrandKitId,
    manageMember: user(manageMember),
    manager: user(manager),
    organizationId: organization.id,
    other,
    otherKit: other.defaultBrandKitId,
    owner: user(owner),
    reader: user(reader),
    writeMember: user(writeMember),
  };
};

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
