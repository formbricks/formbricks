import { client, drain, kitRelations, queued, seed } from "./__mocks__/authorization-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TAuthorizationActor } from "@/lib/authorization";
import {
  assertCanManageBrandKit,
  assertCanSetWorkspaceDefaultBrandKit,
  assertCanUseBrandKit,
  canManageBrandKits,
  listUsableBrandKits,
} from "./authorization";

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
});
