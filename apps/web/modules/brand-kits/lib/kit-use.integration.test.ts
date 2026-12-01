import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { setWorkspaceDefaultBrandKit } from "./service";

/**
 * ADR-0066 against real PostgreSQL: a write that stores a kit (a survey's, a Workspace default kit)
 * re-checks inside its transaction that the kit is available in the workspace, and serializes with a save
 * that narrows the kit, so a narrowing that commits while the write waits is not slipped past.
 */
describe("using a kit inside the write", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  const narrowTo = (brandKitId: string, workspaceId: string) =>
    prisma.brandKit.update({
      where: { id: brandKitId },
      data: { availability: "workspaces", workspaces: { create: { workspaceId } } },
    });

  test("a Workspace default kit not available in the workspace is refused, and nothing is written", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });
    await narrowTo(kit.id, germany.id);

    await expect(setWorkspaceDefaultBrandKit(austria.id, kit.id)).rejects.toBeInstanceOf(AuthorizationError);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: austria.id } })).defaultBrandKitId).toBe(
      austria.defaultBrandKitId
    );
  });

  test("a kit of another organization is not found", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

    await expect(setWorkspaceDefaultBrandKit(germany.id, elsewhere.defaultBrandKitId!)).rejects.toMatchObject(
      {
        name: "BrandKitNotUsableError",
        reason: "not_found",
      }
    );
  });

  test("a narrowing that commits while the write waits on the kit refuses the write", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });

    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // What `updateBrandKit` does when it narrows: the kit row FOR UPDATE, then the availability rows.
    const narrowing = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "BrandKit" WHERE "id" = ${kit.id} FOR UPDATE`;
        locked();
        await released;
        await tx.brandKitWorkspace.create({ data: { brandKitId: kit.id, workspaceId: germany.id } });
        await tx.brandKit.update({ where: { id: kit.id }, data: { availability: "workspaces" } });
      },
      { timeout: 20_000 }
    );
    await lockTaken;

    const write = setWorkspaceDefaultBrandKit(austria.id, kit.id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await narrowing;

    await expect(write).rejects.toBeInstanceOf(AuthorizationError);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: austria.id } })).defaultBrandKitId).toBe(
      austria.defaultBrandKitId
    );
  });
});
