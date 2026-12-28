import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BrandKitInUseError, BrandKitNotFoundError, BrandKitReplacementInvalidError } from "./kit-errors";
import { deleteBrandKitFilesBestEffort } from "./kit-storage";
import { createBrandKit, deleteBrandKit, getBrandKit } from "./kits";
import { createSurvey, getBrand, kitOf } from "./kits.test-helpers";

// The bucket is not part of this suite; what matters is that a deleted kit's images are asked to go.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));

/**
 * Deleting a kit (ENG-7662) against real PostgreSQL: the in-use rule, which leans on the NO ACTION
 * foreign keys of ENG-7660, a replacement taking over what used the kit, and the kit's images.
 */

describe("brand kit delete", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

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
      popups: [],
      popupCount: 0,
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

  test("a kit only a Pop-up wears can't be deleted; a replacement takes the Pop-up over", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const { id: popupKit } = await createBrandKit({
      organizationId,
      name: "Pop-up kit",
      isMultipleKitsAllowed: true,
    });
    const { id: spare } = await createBrandKit({
      organizationId,
      name: "Spare",
      isMultipleKitsAllowed: true,
    });
    // ADR 0109: the kit is a column of the Pop-up's row; an archived Pop-up still wears it.
    const popup = await prisma.creative.create({
      data: {
        name: "Beta pop-up",
        type: "popup",
        workspaceId: germany.id,
        brandKitId: popupKit,
        archivedAt: new Date(),
        content: { accessibleName: null, sections: [] },
        styling: {},
      },
    });

    const inUse = await deleteBrandKit(organizationId, popupKit).catch((error: unknown) => error);
    expect(inUse).toBeInstanceOf(BrandKitInUseError);
    expect((inUse as BrandKitInUseError).usage).toMatchObject({
      popups: [{ id: popup.id, name: "Beta pop-up", workspaceId: germany.id, workspaceName: "Germany" }],
      popupCount: 1,
      surveyCount: 0,
    });

    const result = await deleteBrandKit(organizationId, popupKit, spare);
    expect(result.replacement).toMatchObject({ popupsMoved: 1 });
    expect((await prisma.creative.findUniqueOrThrow({ where: { id: popup.id } })).brandKitId).toBe(spare);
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
      popupsMoved: 0,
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
        styling: { allowStyleOverwrite: true, background: { bg: file("workspace-logo.png") } },
        email: { logo: { type: "custom", url: file("copied-bg.jpg") } },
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
});
