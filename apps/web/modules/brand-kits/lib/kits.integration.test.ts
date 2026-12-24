import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import { getKitContrastWarnings } from "./contrast";
import { toFormStyling } from "./editor-form";
import {
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitLimitReachedError,
  BrandKitNameTakenError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import { createBrandKit, getBrandKit, listBrandKitDetails, listBrandKits, updateBrandKit } from "./kits";
import { createSurvey, kitOf, workspaceIdsOf } from "./kits.test-helpers";

// The bucket is not part of this suite.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));

/**
 * Kit CRUD for Organization settings › Brand kits (ENG-7662) against real PostgreSQL: the usage counts
 * the list shows, the one-kit plan rule, the workspaces a save reaches, stale saves and the email style.
 * Deleting a kit is in kits-delete.integration.test.ts.
 */

describe("brand kits CRUD", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("a workspace without an organization default gets the same readable styling as New brand kit", async () => {
    const workspace = await createWorkspace(organizationId, { name: "First" }, { workspaceLimit: null });
    const { id } = await createBrandKit({ organizationId, name: "Second", isMultipleKitsAllowed: true });

    const manual = await getBrandKit(organizationId, id);
    expect(getKitContrastWarnings(toFormStyling(workspace.styling))).toEqual([]);
    expect(workspace.styling).toEqual(manual?.styling);
  });

  test("lists each kit with where it is the default and how many surveys use it", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const aeg = await kitOf(germany.id);
    await prisma.workspace.update({ where: { id: austria.id }, data: { defaultBrandKitId: aeg } });
    await prisma.organization.update({ where: { id: organizationId }, data: { defaultBrandKitId: aeg } });
    await createSurvey(germany.id, "NPS");
    await createSurvey(austria.id, "CSAT");
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

    const kits = await listBrandKits(organizationId);

    expect(kits.map((kit) => kit.name)).toEqual(["Austria", "Germany"]);
    expect(kits.find((kit) => kit.id === aeg)).toMatchObject({
      name: "Germany",
      isOrganizationDefault: true,
      defaultForWorkspaces: [
        { id: austria.id, name: "Austria" },
        { id: germany.id, name: "Germany" },
      ],
      surveyCount: 2,
    });
    expect(kits.find((kit) => kit.id !== aeg)).toMatchObject({
      isOrganizationDefault: false,
      defaultForWorkspaces: [],
      surveyCount: 0,
    });
  });

  test("every plan has one kit; another needs the plan, and names are unique", async () => {
    await expect(
      createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: false })
    ).resolves.toEqual({ id: expect.any(String) });
    await expect(
      createBrandKit({ organizationId, name: "Electrolux", isMultipleKitsAllowed: false })
    ).rejects.toBeInstanceOf(BrandKitsPlanRequiredError);

    const { id } = await createBrandKit({
      organizationId,
      name: " Electrolux ",
      isMultipleKitsAllowed: true,
    });
    expect(await getBrandKit(organizationId, id)).toMatchObject({
      name: "Electrolux",
      availability: "all",
      styling: { allowStyleOverwrite: true },
      logo: null,
      customCss: null,
      surveyCount: 0,
    });
    await expect(
      createBrandKit({ organizationId, name: "Electrolux", isMultipleKitsAllowed: true })
    ).rejects.toBeInstanceOf(BrandKitNameTakenError);
  });

  test("a save changes the kit, and reaches the workspaces whose surveys or default use it", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const sweden = await createWorkspace(organizationId, { name: "Sweden" }, { workspaceLimit: null });
    const aeg = await kitOf(germany.id);
    await createSurvey(austria.id, "Uses AEG", aeg);

    const saved = await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      name: "AEG",
      styling: { allowStyleOverwrite: false, brandColor: { light: "#ff0000" } },
      logo: { url: "https://example.com/aeg.png" },
    });

    expect(saved.kit).toMatchObject({
      name: "AEG",
      styling: { allowStyleOverwrite: false, brandColor: { light: "#ff0000" } },
      logo: { url: "https://example.com/aeg.png" },
      surveyCount: 1,
    });
    expect([...(await workspaceIdsOf(aeg))].sort()).toEqual([austria.id, germany.id].sort());

    await prisma.brandKit.update({ where: { id: aeg }, data: { availability: "all" } });
    expect([...(await workspaceIdsOf(aeg))].sort()).toEqual([austria.id, germany.id, sweden.id].sort());
  });

  test("a renamed kit can't take another kit's name", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });

    await expect(
      updateBrandKit({ organizationId, brandKitId: await kitOf(germany.id), name: "Austria" })
    ).rejects.toBeInstanceOf(BrandKitNameTakenError);
  });

  test("a kit of another organization is not found", async () => {
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

    expect(await getBrandKit(organizationId, await kitOf(elsewhere.id))).toBeNull();
  });

  // CODING_STANDARDS "Input Limits": records created have a cap that names itself.
  test("an organization holds at most BRAND_KIT_ORGANIZATION_LIMIT kits", async () => {
    await prisma.brandKit.createMany({
      data: Array.from({ length: BRAND_KIT_ORGANIZATION_LIMIT }, (_, index) => ({
        organizationId,
        name: `Kit ${index}`,
        styling: { allowStyleOverwrite: true },
      })),
    });

    const refused = await createBrandKit({
      organizationId,
      name: "One more",
      isMultipleKitsAllowed: true,
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(BrandKitLimitReachedError);
    expect(refused).toMatchObject({
      limit: BRAND_KIT_ORGANIZATION_LIMIT,
      count: BRAND_KIT_ORGANIZATION_LIMIT,
    });
    expect(await prisma.brandKit.count({ where: { organizationId } })).toBe(BRAND_KIT_ORGANIZATION_LIMIT);
  });

  test("the v3 list pages the kits by name after the cursor's name", async () => {
    await prisma.brandKit.createMany({
      data: ["Delta", "Alpha", "Charlie", "Bravo"].map((name) => ({
        organizationId,
        name,
        styling: { allowStyleOverwrite: true },
      })),
    });

    const first = await listBrandKitDetails(organizationId, { limit: 3 });
    expect(first.kits.map((kit) => kit.name)).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(first.hasMore).toBe(true);

    const second = await listBrandKitDetails(organizationId, { limit: 3, afterName: "Charlie" });
    expect(second.kits.map((kit) => kit.name)).toEqual(["Delta"]);
    expect(second.hasMore).toBe(false);
  });

  // CODING_STANDARDS "API Design": a save that can race takes the updatedAt compare-and-set.
  test("a save from a stale read is refused and writes nothing; a fresh one goes through", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kitId = await kitOf(germany.id);
    const loaded = (await getBrandKit(organizationId, kitId))!;

    const first = await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      name: "First",
      expectedUpdatedAt: new Date(loaded.updatedAt),
    });

    const stale = await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      name: "Second",
      expectedUpdatedAt: new Date(loaded.updatedAt),
    }).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(BrandKitChangedError);
    expect((stale as BrandKitChangedError).currentUpdatedAt.toISOString()).toBe(first.kit.updatedAt);
    expect((await getBrandKit(organizationId, kitId))?.name).toBe("First");

    await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      name: "Second",
      expectedUpdatedAt: new Date(first.kit.updatedAt),
    });
    expect((await getBrandKit(organizationId, kitId))?.name).toBe("Second");
  });

  test("the audit's previous kit is the one the save replaced", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kitId = await kitOf(germany.id);
    await updateBrandKit({ organizationId, brandKitId: kitId, name: "First" });

    const { previous } = await updateBrandKit({ organizationId, brandKitId: kitId, name: "Second" });

    expect(previous.name).toBe("First");
  });

  test("an email style save merges into the stored one, null follows the survey style again", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kitId = await kitOf(germany.id);
    const unset = {
      logo: null,
      brand: null,
      brandText: null,
      cardBackground: null,
      cardText: null,
      canvasBackground: null,
      canvasText: null,
      footer: null,
      font: null,
    };
    expect((await getBrandKit(organizationId, kitId))?.email).toEqual(unset);

    await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      email: { brand: "#0f766e", logo: { type: "none" }, footer: '<p style="color:red"><b>Acme</b></p>' },
    });
    const { kit, previous } = await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      email: { brand: null, cardText: "#111111" },
    });

    // Footer HTML is stored sanitized; only what an owner set is stored.
    expect(kit.email).toEqual({
      ...unset,
      logo: { type: "none" },
      cardText: "#111111",
      footer: "<p><b>Acme</b></p>",
    });
    expect(previous.email).toMatchObject({ brand: "#0f766e" });
    expect(
      (await prisma.brandKit.findUniqueOrThrow({ where: { id: kitId }, select: { email: true } })).email
    ).toEqual({ logo: { type: "none" }, cardText: "#111111", footer: "<p><b>Acme</b></p>" });

    await updateBrandKit({ organizationId, brandKitId: kitId, email: null });
    expect(
      (await prisma.brandKit.findUniqueOrThrow({ where: { id: kitId }, select: { email: true } })).email
    ).toBeNull();
  });

  test("an email logo stored outside the organization is refused like the kit's other images", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kitId = await kitOf(germany.id);
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

    await expect(
      updateBrandKit({
        organizationId,
        brandKitId: kitId,
        email: { logo: { type: "custom", url: `/storage/${elsewhere.id}/public/logo.png` } },
      })
    ).rejects.toEqual(new BrandKitImageLocationError("email"));

    const { kit } = await updateBrandKit({
      organizationId,
      brandKitId: kitId,
      email: { logo: { type: "custom", url: `/storage/${germany.id}/public/logo.png` } },
    });
    expect(kit.email.logo).toEqual({ type: "custom", url: `/storage/${germany.id}/public/logo.png` });
  });
});
