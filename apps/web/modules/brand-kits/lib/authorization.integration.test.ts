import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import type { TAuthorizationActor } from "@/lib/authorization";
import { runAuthzedBackfill } from "@/lib/authzed/backfill";
import { createAuthzedBackfillApply, createAuthzedBackfillNoopApply } from "@/lib/authzed/backfill-apply";
import { getAuthzedClient } from "@/lib/authzed/client";
import { AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN } from "@/lib/authzed/constants";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { getSurvey, updateSurveyInternal } from "@/lib/survey/service";
import {
  assertCanManageBrandKit,
  assertCanSetWorkspaceDefaultBrandKit,
  assertCanUseBrandKit,
  canManageBrandKits,
  listUsableBrandKits,
} from "./authorization";

/**
 * ADR-0068 against a real PostgreSQL and SpiceDB: kit and availability writes (and the brand kit triggers
 * that give a new workspace its kit) → outbox → projector → graph → the server checks later tickets call.
 */

const client = () => getAuthzedClient();

const drain = async (): Promise<void> => {
  const result = await drainAuthzedOutbox();
  expect(result).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });
};

/** What the writes since the last drain queued, as `targetType:grant|revocation`, sorted. */
const queued = async (): Promise<ReadonlyArray<string>> =>
  (
    await prisma.authzedProjectionOutbox.findMany({
      where: { processedAt: null },
      select: { isRevocation: true, targetType: true },
    })
  )
    .map(({ isRevocation, targetType }) => `${targetType}:${isRevocation ? "revocation" : "grant"}`)
    .sort();

const kitRelations = async (brandKitId: string): Promise<ReadonlyArray<string>> =>
  (
    await client().readRelationships({
      filter: { resourceId: brandKitId, resourceType: "brand_kit" },
      limit: 100,
    })
  ).relationships
    .map(({ relation, subject }) => `${relation}@${subject.objectType}:${subject.objectId}`)
    .sort();

const user = (id: string): TAuthorizationActor => ({ type: "user", id });

const seed = async () => {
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

describe("brand kits checked in SpiceDB (ADR-0068)", () => {
  test("kits are projected with their organization, and the selected workspaces or the all-workspaces marker", async () => {
    const { everywhere, main, mainKit, organizationId } = await seed();

    expect(await kitRelations(mainKit)).toEqual([
      `organization@organization:${organizationId}`,
      `workspace@workspace:${main.id}`,
    ]);
    expect(await kitRelations(everywhere)).toEqual([
      `all_workspaces@brand_kit:${everywhere}`,
      `organization@organization:${organizationId}`,
    ]);
  });

  test("owners and managers manage every kit; nobody else, and no API key, does", async () => {
    const s = await seed();

    for (const actor of [s.owner, s.manager]) {
      for (const kit of [s.mainKit, s.otherKit, s.everywhere]) {
        await expect(assertCanManageBrandKit(actor, kit)).resolves.toBeUndefined();
      }
      await expect(canManageBrandKits(actor, s.organizationId)).resolves.toBe(true);
    }
    for (const actor of [s.manageMember, s.writeMember, s.reader, s.apiKey]) {
      await expect(assertCanManageBrandKit(actor, s.mainKit)).rejects.toThrow(AuthorizationError);
      await expect(canManageBrandKits(actor, s.organizationId)).resolves.toBe(false);
    }

    // The kit's own node agrees: `brand_kit#manage`, which the lookups read.
    const manage = async (actorId: string) =>
      (
        await client().checkPermission({
          permission: "manage",
          resource: { objectId: s.mainKit, objectType: "brand_kit" },
          subject: { objectId: actorId, objectType: "user" },
        })
      ).allowed;
    await expect(manage(s.owner.id)).resolves.toBe(true);
    await expect(manage(s.manager.id)).resolves.toBe(true);
    await expect(manage(s.manageMember.id)).resolves.toBe(false);
  });

  test("anyone who can write in a workspace can use the kits available there, and only those", async () => {
    const s = await seed();

    for (const actor of [s.owner, s.manager, s.manageMember, s.writeMember, s.apiKey]) {
      await expect(
        assertCanUseBrandKit({ actor, brandKitId: s.everywhere, workspaceId: s.main.id })
      ).resolves.toBeUndefined();
      await expect(
        assertCanUseBrandKit({ actor, brandKitId: s.mainKit, workspaceId: s.main.id })
      ).resolves.toBeUndefined();
      // The other workspace's kit is not available in Main.
      await expect(
        assertCanUseBrandKit({ actor, brandKitId: s.otherKit, workspaceId: s.main.id })
      ).rejects.toThrow(AuthorizationError);
    }
    // A read-only member can't write in Main, so uses no kit there.
    await expect(
      assertCanUseBrandKit({ actor: s.reader, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).rejects.toThrow(AuthorizationError);
    // Main's members can't write in Other.
    await expect(
      assertCanUseBrandKit({ actor: s.manageMember, brandKitId: s.everywhere, workspaceId: s.other.id })
    ).rejects.toThrow(AuthorizationError);

    const names = async (actor: TAuthorizationActor) =>
      (await listUsableBrandKits({ actor, workspaceId: s.main.id })).map(({ name }) => name);
    await expect(names(s.manageMember)).resolves.toEqual(["Everywhere", "Main"]);
    await expect(names(s.apiKey)).resolves.toEqual(["Everywhere", "Main"]);
    await expect(names(s.reader)).resolves.toEqual([]);
  });

  test("setting a Workspace default kit needs use and workspace Manage access", async () => {
    const s = await seed();

    for (const actor of [s.owner, s.manageMember]) {
      await expect(
        assertCanSetWorkspaceDefaultBrandKit({ actor, brandKitId: s.everywhere, workspaceId: s.main.id })
      ).resolves.toBeUndefined();
    }
    for (const actor of [s.writeMember, s.apiKey, s.reader]) {
      await expect(
        assertCanSetWorkspaceDefaultBrandKit({ actor, brandKitId: s.everywhere, workspaceId: s.main.id })
      ).rejects.toThrow(AuthorizationError);
    }
    await expect(
      assertCanSetWorkspaceDefaultBrandKit({
        actor: s.manageMember,
        brandKitId: s.otherKit,
        workspaceId: s.main.id,
      })
    ).rejects.toThrow(AuthorizationError);
  });

  test("a kit of another organization, or an unknown one, is not found", async () => {
    const s = await seed();
    const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
    const foreignKit = await prisma.brandKit.create({
      data: { availability: "all", name: "Foreign", organizationId: foreign.id },
    });
    await drain();

    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: foreignKit.id, workspaceId: s.main.id })
    ).rejects.toThrow(ResourceNotFoundError);
    await expect(
      assertCanUseBrandKit({
        actor: s.owner,
        brandKitId: "clunknownbrandkit000000000",
        workspaceId: s.main.id,
      })
    ).rejects.toThrow(ResourceNotFoundError);
    await expect(assertCanManageBrandKit(s.owner, "clunknownbrandkit000000000")).rejects.toThrow(
      ResourceNotFoundError
    );
    // An owner of one organization doesn't manage another's kit.
    await expect(assertCanManageBrandKit(s.owner, foreignKit.id)).rejects.toThrow(AuthorizationError);
  });

  test("a kit available in all workspaces is usable in a workspace created after it, with no new edge", async () => {
    const s = await seed();
    const before = await kitRelations(s.everywhere);

    const later = await prisma.workspace.create({
      data: { name: "Later", organizationId: s.organizationId },
      select: { defaultBrandKitId: true, id: true },
    });
    // The new workspace's own fresh kit, and its availability there, are queued; nothing for `everywhere`.
    expect(await queued()).toEqual(
      expect.arrayContaining(["brand_kit:grant", "brand_kit:grant", "workspace:grant"])
    );
    await drain();

    expect(await kitRelations(s.everywhere)).toEqual(before);
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: s.everywhere, workspaceId: later.id })
    ).resolves.toBeUndefined();
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: later.defaultBrandKitId, workspaceId: later.id })
    ).resolves.toBeUndefined();
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: s.mainKit, workspaceId: later.id })
    ).rejects.toThrow(AuthorizationError);
  });

  test("removing a workspace from a kit's availability removes use there, as a revocation", async () => {
    const s = await seed();
    await prisma.brandKitWorkspace.create({ data: { brandKitId: s.mainKit, workspaceId: s.other.id } });
    expect(await queued()).toEqual(["brand_kit:grant"]);
    await drain();
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: s.mainKit, workspaceId: s.other.id })
    ).resolves.toBeUndefined();

    await prisma.brandKitWorkspace.delete({
      where: { brandKitId_workspaceId: { brandKitId: s.mainKit, workspaceId: s.other.id } },
    });
    expect(await queued()).toEqual(["brand_kit:revocation"]);
    await drain();
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: s.mainKit, workspaceId: s.other.id })
    ).rejects.toThrow(AuthorizationError);

    // Narrowing "All workspaces" to no selected workspace takes the kit from every workspace.
    await prisma.brandKit.update({ where: { id: s.everywhere }, data: { availability: "workspaces" } });
    expect(await queued()).toEqual(["brand_kit:revocation"]);
    await drain();
    expect(await kitRelations(s.everywhere)).toEqual([`organization@organization:${s.organizationId}`]);
    await expect(
      assertCanUseBrandKit({ actor: s.owner, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).rejects.toThrow(AuthorizationError);
  });

  test("deleting a kit queues no revocation and removes its edges", async () => {
    const s = await seed();
    await prisma.brandKitWorkspace.create({ data: { brandKitId: s.everywhere, workspaceId: s.main.id } });
    await drain();

    await prisma.brandKit.delete({ where: { id: s.everywhere } });
    expect((await queued()).filter((entry) => entry.endsWith("revocation"))).toEqual([]);
    await drain();
    expect(await kitRelations(s.everywhere)).toEqual([]);
  });

  // The SpiceDB check runs before the write; a narrowing that commits before the write's transaction is
  // refused by the database check inside it, even while the graph still has the old edge.
  test("a survey save re-checks the kit's availability inside its transaction", async () => {
    const s = await seed();
    const created = await prisma.survey.create({
      data: { name: "Kit survey", workspaceId: s.main.id },
      select: { id: true },
    });
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");
    // Narrowed away from Main in the database; the outbox is not drained, so SpiceDB still allows it.
    await prisma.brandKit.update({
      where: { id: s.everywhere },
      data: { availability: "workspaces", workspaces: { create: { workspaceId: s.other.id } } },
    });
    await expect(
      assertCanUseBrandKit({ actor: s.writeMember, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).resolves.toBeUndefined();

    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    expect(
      (await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { brandKitId: true } }))
        .brandKitId
    ).toBe(s.mainKit);
  });

  test("a save refused for its kit leaves the survey's targeting as it was", async () => {
    const s = await seed();
    const segment = await prisma.segment.create({
      data: { filters: [], isPrivate: true, title: "private", workspaceId: s.main.id },
      select: { id: true },
    });
    const created = await prisma.survey.create({
      data: { name: "Kit survey", segmentId: segment.id, type: "link", workspaceId: s.main.id },
      select: { id: true },
    });
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");
    // Narrowed away from Main in the database; SpiceDB still allows it (the outbox is not drained).
    await prisma.brandKit.update({
      where: { id: s.everywhere },
      data: { availability: "workspaces", workspaces: { create: { workspaceId: s.other.id } } },
    });

    // A link survey's save unlinks and deletes its private segment, unless the save is refused first.
    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    expect(
      await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { segmentId: true } })
    ).toEqual({ segmentId: segment.id });
    expect(await prisma.segment.count({ where: { id: segment.id } })).toBe(1);
  });

  test("a survey can't be saved with a kit that isn't available in its workspace", async () => {
    const s = await seed();
    const created = await prisma.survey.create({
      data: { name: "Kit survey", workspaceId: s.main.id },
      select: { brandKitId: true, id: true },
    });
    // The survey took its workspace's default kit.
    expect(created.brandKitId).toBe(s.mainKit);
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");

    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.otherKit }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.reader })
    ).rejects.toThrow(AuthorizationError);
    // No actor, no kit change.
    await expect(updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true)).rejects.toThrow(
      AuthorizationError
    );
    expect(
      (await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { brandKitId: true } }))
        .brandKitId
    ).toBe(s.mainKit);

    const saved = await updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, {
      actor: s.writeMember,
    });
    expect(saved.brandKitId).toBe(s.everywhere);
    // A save that keeps the kit is not checked: the kit may since have stopped being offered.
    await expect(updateSurveyInternal({ ...saved, name: "Renamed" }, true)).resolves.toMatchObject({
      brandKitId: s.everywhere,
      name: "Renamed",
    });
  });

  test("the backfill projects every kit into an emptied graph, and reconciliation then finds no drift", async () => {
    const s = await seed();
    const kits = await prisma.brandKit.findMany({ select: { id: true } });
    expect(kits).toHaveLength(3);
    for (const { id } of kits) {
      await client().deleteRelationships({ resourceId: id, resourceType: "brand_kit" });
    }

    const request = {
      maxPrune: AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN,
      prune: false,
      scope: { kind: "all" },
    } as const;
    const drift = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(drift.status).toBe("drifted");
    expect(drift.counters.missing).toBe(kits.length);

    await runAuthzedBackfill(
      { ...request, mode: "apply" },
      { apply: createAuthzedBackfillApply(), client: client() }
    );
    const audit = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(audit.status).toBe("reconciled");
    await expect(
      assertCanUseBrandKit({ actor: s.writeMember, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).resolves.toBeUndefined();
  });

  test("the backfill reports a kit that drifted to the wrong availability, and repairs it", async () => {
    const s = await seed();
    // A forged selected-workspace edge on a kit available in all workspaces.
    await client().writeRelationships([
      {
        operation: "touch",
        relationship: {
          relation: "workspace",
          resource: { objectId: s.everywhere, objectType: "brand_kit" },
          subject: { objectId: s.other.id, objectType: "workspace" },
        },
      },
    ]);
    const request = {
      maxPrune: AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN,
      prune: false,
      scope: { kind: "organization", organizationId: s.organizationId },
    } as const;
    const drift = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(drift.mismatchedPermissions).toContainEqual(
      expect.objectContaining({ source: { brandKitId: s.everywhere, kind: "brandKit" } })
    );

    await runAuthzedBackfill(
      { ...request, mode: "apply" },
      { apply: createAuthzedBackfillApply(), client: client() }
    );
    expect(await kitRelations(s.everywhere)).toEqual([
      `all_workspaces@brand_kit:${s.everywhere}`,
      `organization@organization:${s.organizationId}`,
    ]);
  });
});
