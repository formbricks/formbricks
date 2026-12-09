import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import {
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitReplacementInvalidError,
  BrandKitsPlanRequiredError,
} from "./kit-errors";
import { deleteBrandKitFilesBestEffort } from "./kit-storage";
import {
  brandKitWorkspaceIdBatches,
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  listBrandKitDetails,
  listBrandKits,
  updateBrandKit,
} from "./kits";

// The bucket is not part of this suite; what matters is that a deleted kit's images are asked to go.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));

/**
 * Kit CRUD for Organization settings › Brand kits (ENG-7662) against real PostgreSQL: the usage counts
 * the list shows, the one-kit plan rule, the workspaces a save reaches and the in-use rule for delete,
 * which leans on the NO ACTION foreign keys of ENG-7660.
 */

const kitOf = async (workspaceId: string) =>
  (
    await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    })
  ).defaultBrandKitId;

/** The kit by id, whichever organization it is in: for assertions on rows a refusal must leave alone. */
const getBrand = async (brandKitId: string) => {
  const { organizationId } = await prisma.brandKit.findUniqueOrThrow({
    where: { id: brandKitId },
    select: { organizationId: true },
  });
  return (await getBrandKit(organizationId, brandKitId))!;
};

const createSurvey = (workspaceId: string, name: string, brandKitId?: string) =>
  prisma.survey.create({
    data: { name, workspaceId, ...(brandKitId ? { brandKitId } : {}) },
    select: { id: true },
  });

const workspaceIdsOf = async (brandKitId: string): Promise<string[]> => {
  const ids: string[] = [];
  for await (const batch of brandKitWorkspaceIdBatches(brandKitId)) ids.push(...batch);
  return ids;
};

describe("brand kits CRUD", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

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

  test("a kit in use can't be deleted and says what uses it; an unused kit can", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const aeg = await kitOf(germany.id);
    await createSurvey(germany.id, "NPS");
    const { id: spare } = await createBrandKit({
      organizationId,
      name: "Spare",
      isMultipleKitsAllowed: true,
    });
    const { id: orgDefault } = await createBrandKit({
      organizationId,
      name: "Org default",
      isMultipleKitsAllowed: true,
    });
    await prisma.organization.update({
      where: { id: organizationId },
      data: { defaultBrandKitId: orgDefault },
    });

    const inUse = await deleteBrandKit(organizationId, aeg).catch((error: unknown) => error);
    expect(inUse).toBeInstanceOf(BrandKitInUseError);
    expect((inUse as BrandKitInUseError).usage).toEqual({
      surveys: [{ id: expect.any(String), name: "NPS", workspaceId: germany.id, workspaceName: "Germany" }],
      surveyCount: 1,
      workflows: [],
      workflowCount: 0,
      workspaces: [{ id: germany.id, name: "Germany" }],
      isOrganizationDefault: false,
    });

    const isDefault = await deleteBrandKit(organizationId, orgDefault).catch((error: unknown) => error);
    expect((isDefault as BrandKitInUseError).usage).toMatchObject({ isOrganizationDefault: true });

    expect(deleteBrandKitFilesBestEffort).not.toHaveBeenCalled();
    await deleteBrandKit(organizationId, spare);
    // Decision 4: a kit's images go with the kit.
    expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith(spare, []);
    expect(await getBrandKit(organizationId, spare)).toBeNull();
    expect(await getBrandKit(organizationId, aeg)).not.toBeNull();
  });

  test("a kit in use is deleted when a replacement takes over its surveys, defaults and availability", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const germanKit = await kitOf(germany.id);
    const austrianKit = await kitOf(austria.id);
    // Each upgraded kit is available only in its own workspace, so the merge has to widen the survivor.
    expect((await getBrand(austrianKit)).availableWorkspaceIds).toEqual([austria.id]);
    await prisma.organization.update({
      where: { id: organizationId },
      data: { defaultBrandKitId: germanKit },
    });
    const nps = await createSurvey(germany.id, "NPS");
    const csat = await createSurvey(germany.id, "CSAT");
    const own = await createSurvey(austria.id, "Own");

    const result = await deleteBrandKit(organizationId, germanKit, austrianKit);

    expect(result.replacement).toEqual({
      brandKitId: austrianKit,
      surveysMoved: 2,
      workflowsMoved: 0,
      workspacesMoved: 1,
      organizationDefaultMoved: true,
    });
    expect(await getBrandKit(organizationId, germanKit)).toBeNull();
    const surveys = await prisma.survey.findMany({
      where: { id: { in: [nps.id, csat.id, own.id] } },
      select: { brandKitId: true },
    });
    expect(surveys.map((survey) => survey.brandKitId)).toEqual([austrianKit, austrianKit, austrianKit]);
    expect(await kitOf(germany.id)).toBe(austrianKit);
    expect(await kitOf(austria.id)).toBe(austrianKit);
    expect(
      (await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } })).defaultBrandKitId
    ).toBe(austrianKit);
    const survivor = await getBrand(austrianKit);
    expect(survivor.availability).toBe("workspaces");
    expect([...survivor.availableWorkspaceIds].sort()).toEqual([austria.id, germany.id].sort());
    expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith(germanKit, expect.any(Array));
  });

  test("a replacement of another organization, or the kit itself, is refused and nothing moves", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const germanKit = await kitOf(germany.id);
    const survey = await createSurvey(germany.id, "NPS");
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });
    const foreignKit = await kitOf(elsewhere.id);

    await expect(deleteBrandKit(organizationId, germanKit, foreignKit)).rejects.toBeInstanceOf(
      BrandKitReplacementInvalidError
    );
    await expect(deleteBrandKit(organizationId, germanKit, germanKit)).rejects.toBeInstanceOf(
      BrandKitReplacementInvalidError
    );
    // A kit of another organization is not found from here, whichever side it is on.
    await expect(deleteBrandKit(other, germanKit, foreignKit)).rejects.toBeInstanceOf(BrandKitNotFoundError);

    expect(await getBrandKit(organizationId, germanKit)).not.toBeNull();
    expect(await kitOf(germany.id)).toBe(germanKit);
    expect(
      (await prisma.survey.findUniqueOrThrow({ where: { id: survey.id }, select: { brandKitId: true } }))
        .brandKitId
    ).toBe(germanKit);
    expect((await getBrand(foreignKit)).availableWorkspaceIds).toEqual([elsewhere.id]);
  });

  test("deleting an upgraded kit deletes its workspace-filed images only where nothing else shows them", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const file = (name: string) => `/storage/${germany.id}/public/${name}`;
    const { id: upgraded } = await createBrandKit({
      organizationId,
      name: "Upgraded",
      isMultipleKitsAllowed: true,
    });
    await prisma.brandKit.update({
      where: { id: upgraded },
      data: {
        logo: { url: file("logo.png") },
        faviconUrl: file("shared.ico"),
        linkPreviewImageUrl: file("survey-bg.jpg"),
        styling: { background: { bg: file("workspace-logo.png"), image: file("copied-bg.jpg") } },
      },
    });
    // Another kit shows one file, a survey of the workspace another, the workspace's legacy logo a third.
    const { id: other } = await createBrandKit({
      organizationId,
      name: "Other",
      isMultipleKitsAllowed: true,
    });
    await prisma.brandKit.update({ where: { id: other }, data: { faviconUrl: file("shared.ico") } });
    await prisma.survey.create({
      data: {
        name: "Styled",
        workspaceId: germany.id,
        styling: { background: { bg: file("survey-bg.jpg") } },
      },
    });
    await prisma.$executeRaw`UPDATE "Workspace" SET "logo" = ${JSON.stringify({ url: file("workspace-logo.png") })}::JSONB WHERE "id" = ${germany.id}`;
    // A survey copied into Austria kept its styling, background included (CodeRabbit 4765585411).
    await prisma.survey.create({
      data: {
        name: "Copied",
        workspaceId: austria.id,
        styling: { background: { bg: file("copied-bg.jpg") } },
      },
    });

    await deleteBrandKit(organizationId, upgraded);

    expect(deleteBrandKitFilesBestEffort).toHaveBeenCalledWith(upgraded, [`${germany.id}/public/logo.png`]);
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
        styling: {},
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
      data: ["Delta", "Alpha", "Charlie", "Bravo"].map((name) => ({ organizationId, name, styling: {} })),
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
