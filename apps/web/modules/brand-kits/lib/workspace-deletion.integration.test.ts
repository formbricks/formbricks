import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";
import { createWorkspace, deleteWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { deleteBrandKitFilesBestEffort, isBrandKitImageFile } from "./kit-storage";

// The bucket is not part of this suite; what matters is which files are asked to go, and which to stay.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));
vi.mock("@/modules/storage/service", () => ({ deleteWorkspaceFilesBestEffort: vi.fn() }));

/**
 * Review fix 8 against real PostgreSQL: deleting a workspace deletes the kits it leaves available nowhere
 * and used by nothing — they would only count toward the plan limit — and keeps every other kit.
 */
describe("deleting a workspace", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  const kitOnlyIn = (name: string, workspaceId: string) =>
    prisma.brandKit.create({
      data: {
        organizationId,
        name,
        styling: {},
        availability: "workspaces",
        workspaces: { create: { workspaceId } },
      },
    });
  const exists = async (id: string) => (await prisma.brandKit.count({ where: { id } })) > 0;

  test("deletes the kits it leaves available nowhere and unused, and keeps the others", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const germanyFresh = germany.defaultBrandKitId!;
    const onlyGermany = await kitOnlyIn("Only Germany", germany.id);
    // A copy into Austria kept its kit, which is not available there (ADR-0065).
    const usedInAustria = await kitOnlyIn("Used in Austria", germany.id);
    await prisma.survey.create({
      data: { name: "Copied", workspaceId: austria.id, brandKitId: usedInAustria.id },
    });
    const orgDefault = await kitOnlyIn("Organization default", germany.id);
    await prisma.organization.update({
      where: { id: organizationId },
      data: { defaultBrandKitId: orgDefault.id },
    });
    const alsoAustria = await kitOnlyIn("Also Austria", germany.id);
    await prisma.brandKitWorkspace.create({ data: { brandKitId: alsoAustria.id, workspaceId: austria.id } });
    const everywhere = await prisma.brandKit.create({
      data: { organizationId, name: "Everywhere", styling: {}, availability: "all" },
    });

    await deleteWorkspace(germany.id);

    expect(await exists(germanyFresh)).toBe(false);
    expect(await exists(onlyGermany.id)).toBe(false);
    expect(await exists(usedInAustria.id)).toBe(true);
    expect(await exists(orgDefault.id)).toBe(true);
    expect(await exists(alsoAustria.id)).toBe(true);
    expect(await exists(everywhere.id)).toBe(true);
    expect(await exists(austria.defaultBrandKitId!)).toBe(true);
    expect(
      vi
        .mocked(deleteBrandKitFilesBestEffort)
        .mock.calls.map(([id]) => id)
        .sort()
    ).toEqual([germanyFresh, onlyGermany.id].sort());
  });

  test("keeps the files filed under it that a surviving kit still shows, and serves them for the kit", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    // An upgraded kit: its logo was uploaded under Germany; the kit is now also available in Austria.
    const upgraded = await kitOnlyIn("Germany kit", germany.id);
    await prisma.brandKitWorkspace.create({ data: { brandKitId: upgraded.id, workspaceId: austria.id } });
    await prisma.brandKit.update({
      where: { id: upgraded.id },
      data: {
        logo: { url: `https://app.example.com/storage/${germany.id}/public/logo--fid--1.png` },
        styling: { background: { bg: `/storage/${germany.id}/public/bg--fid--2.jpg`, bgType: "upload" } },
      },
    });
    // A kit deleted with Germany shows a file that therefore goes.
    const onlyGermany = await kitOnlyIn("Only Germany", germany.id);
    await prisma.brandKit.update({
      where: { id: onlyGermany.id },
      data: { faviconUrl: `/storage/${germany.id}/public/favicon--fid--3.ico` },
    });

    await deleteWorkspace(germany.id);

    expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ id: germany.id }),
      new Set([`${germany.id}/public/logo--fid--1.png`, `${germany.id}/public/bg--fid--2.jpg`])
    );
    expect(await isBrandKitImageFile(germany.id, "logo--fid--1.png")).toBe(true);
    expect(await isBrandKitImageFile(germany.id, "favicon--fid--3.ico")).toBe(false);
    // Served by key from the files the deletion recorded, never by scanning kits (CodeRabbit 4765585404).
    expect(
      await prisma.brandKitRetainedFile.findMany({
        select: { storageKey: true, brandKitId: true },
        orderBy: { storageKey: "asc" },
      })
    ).toEqual([
      { storageKey: `${germany.id}/public/bg--fid--2.jpg`, brandKitId: upgraded.id },
      { storageKey: `${germany.id}/public/logo--fid--1.png`, brandKitId: upgraded.id },
    ]);

    // Once the kit no longer shows a kept file, it is no longer served; deleting the kit drops its records.
    await prisma.brandKit.update({ where: { id: upgraded.id }, data: { logo: Prisma.DbNull } });
    expect(await isBrandKitImageFile(germany.id, "logo--fid--1.png")).toBe(false);
    expect(await isBrandKitImageFile(germany.id, "bg--fid--2.jpg")).toBe(true);
    await prisma.brandKit.delete({ where: { id: upgraded.id } });
    expect(await prisma.brandKitRetainedFile.count()).toBe(0);
  });
});
