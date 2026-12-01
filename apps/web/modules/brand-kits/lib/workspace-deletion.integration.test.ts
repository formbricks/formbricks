import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace, deleteWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { deleteBrandKitFilesBestEffort } from "./kit-storage";

// The bucket is not part of this suite; what matters is that a deleted kit's images are asked to go.
vi.mock("./kit-storage", () => ({ deleteBrandKitFilesBestEffort: vi.fn() }));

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
});
