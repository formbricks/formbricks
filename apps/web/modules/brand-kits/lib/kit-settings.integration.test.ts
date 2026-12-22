import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BRAND_KIT_ORGANIZATION_LIMIT } from "../types";
import {
  BrandKitAvailabilityInUseError,
  BrandKitLimitReachedError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
} from "./kit-errors";
import {
  createBrandKit,
  getBrandKit,
  getBrandKitWorkspaces,
  setOrganizationDefaultBrandKit,
  updateBrandKit,
} from "./kits";

/**
 * The kit editor's Settings tab (ENG-7666) against real PostgreSQL: where a kit is available, the "in use"
 * rule for narrowing it, the Organization default kit and the fresh kit a new workspace gets without one.
 * The database triggers of ENG-7660 pick a new workspace's kit, so they are part of what is tested.
 */

const kitOf = async (workspaceId: string) =>
  (
    await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    })
  ).defaultBrandKitId;

const createSurvey = (workspaceId: string, name: string, brandKitId: string) =>
  prisma.survey.create({ data: { name, workspaceId, brandKitId }, select: { id: true } });

const newWorkspace = (organizationId: string, name: string) =>
  createWorkspace(organizationId, { name }, { workspaceLimit: null });

describe("brand kit settings", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("a kit limited to selected workspaces is available only there; all workspaces again clears them", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const { id: aeg } = await createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: true });

    const narrowed = await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      availability: { type: "workspaces", workspaceIds: [germany.id] },
    });

    expect(narrowed.kit).toMatchObject({ availability: "workspaces", availableWorkspaceIds: [germany.id] });
    expect(await getBrandKitWorkspaces(organizationId, aeg)).toEqual([
      {
        id: austria.id,
        name: "Austria",
        isAvailable: false,
        defaultBrandKit: { id: await kitOf(austria.id), name: "Austria" },
        surveyCount: 0,
        popupCount: 0,
        workflowCount: 0,
      },
      {
        id: germany.id,
        name: "Germany",
        isAvailable: true,
        defaultBrandKit: { id: await kitOf(germany.id), name: "Germany" },
        surveyCount: 0,
        popupCount: 0,
        workflowCount: 0,
      },
    ]);

    const widened = await updateBrandKit({ organizationId, brandKitId: aeg, availability: { type: "all" } });
    expect(widened.kit).toMatchObject({ availability: "all", availableWorkspaceIds: [] });
    expect((await getBrandKitWorkspaces(organizationId, aeg)).every((row) => row.isAvailable)).toBe(true);
  });

  test("narrowing is blocked while a removed workspace's surveys or default use the kit", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const sweden = await newWorkspace(organizationId, "Sweden");
    const { id: aeg } = await createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: true });
    await createSurvey(austria.id, "CSAT", aeg);
    await createSurvey(germany.id, "NPS", aeg);
    await prisma.workspace.update({ where: { id: sweden.id }, data: { defaultBrandKitId: aeg } });

    const refused = await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      name: "AEG renamed",
      availability: { type: "workspaces", workspaceIds: [germany.id] },
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(BrandKitAvailabilityInUseError);
    expect((refused as BrandKitAvailabilityInUseError).usage).toEqual({
      surveys: [{ id: expect.any(String), name: "CSAT", workspaceId: austria.id, workspaceName: "Austria" }],
      surveyCount: 1,
      workflows: [],
      workflowCount: 0,
      popups: [],
      popupCount: 0,
      workspaces: [{ id: sweden.id, name: "Sweden" }],
      isOrganizationDefault: false,
    });
    // Nothing of the refused save is kept.
    expect(await getBrandKit(organizationId, aeg)).toMatchObject({ name: "AEG", availability: "all" });

    // Keeping the workspaces that use it is allowed; its surveys stay on it.
    const kept = await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      availability: { type: "workspaces", workspaceIds: [germany.id, austria.id, sweden.id] },
    });
    expect([...kept.kit.availableWorkspaceIds].sort()).toEqual([germany.id, austria.id, sweden.id].sort());
    expect(kept.kit.surveyCount).toBe(2);
  });

  test("availability takes only workspaces of the kit's organization", async () => {
    await newWorkspace(organizationId, "Germany");
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await newWorkspace(other, "Elsewhere");
    const { id: aeg } = await createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: true });

    await expect(
      updateBrandKit({
        organizationId,
        brandKitId: aeg,
        availability: { type: "workspaces", workspaceIds: [elsewhere.id] },
      })
    ).rejects.toBeInstanceOf(BrandKitWorkspaceNotFoundError);
    expect(await prisma.brandKitWorkspace.count({ where: { brandKitId: aeg } })).toBe(0);
  });

  test("each workspace row counts that workspace's surveys on the kit", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const aeg = await kitOf(germany.id);
    await createSurvey(germany.id, "NPS", aeg);
    await createSurvey(germany.id, "CSAT", aeg);

    expect(await getBrandKitWorkspaces(organizationId, aeg)).toEqual([
      {
        id: germany.id,
        name: "Germany",
        isAvailable: true,
        defaultBrandKit: { id: aeg, name: "Germany" },
        surveyCount: 2,
        popupCount: 0,
        workflowCount: 0,
      },
    ]);
  });

  test("the Organization default kit keeps its availability, and new workspaces start with it", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const fresh = await kitOf(germany.id);
    expect(germany.freshBrandKit).toEqual({ id: fresh, name: "Germany" });

    const { id: aeg } = await createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: true });
    await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      availability: { type: "workspaces", workspaceIds: [germany.id] },
    });

    expect(await setOrganizationDefaultBrandKit(organizationId, aeg)).toEqual({ previousBrandKitId: null });
    expect(await getBrandKit(organizationId, aeg)).toMatchObject({
      isOrganizationDefault: true,
      availability: "workspaces",
      availableWorkspaceIds: [germany.id],
    });

    const austria = await newWorkspace(organizationId, "Austria");
    expect(await kitOf(austria.id)).toBe(aeg);
    expect(austria.freshBrandKit).toBeNull();
    expect([...(await getBrandKit(organizationId, aeg))!.availableWorkspaceIds].sort()).toEqual(
      [germany.id, austria.id].sort()
    );

    expect(await setOrganizationDefaultBrandKit(organizationId, fresh)).toEqual({ previousBrandKitId: aeg });
  });

  test("a workspace that inherited the Organization default kit reports no fresh kit, whatever changes later", async () => {
    await newWorkspace(organizationId, "Germany");
    const { id: aeg } = await createBrandKit({ organizationId, name: "AEG", isMultipleKitsAllowed: true });
    const { id: pro } = await createBrandKit({ organizationId, name: "Pro", isMultipleKitsAllowed: true });
    await setOrganizationDefaultBrandKit(organizationId, aeg);

    const austria = await newWorkspace(organizationId, "Austria");
    // The default moves on right after the create: the workspace still inherited, it got no fresh kit.
    await setOrganizationDefaultBrandKit(organizationId, pro);

    expect(austria.freshBrandKit).toBeNull();
    expect(await kitOf(austria.id)).toBe(aeg);
  });

  test("at the kit limit, a workspace that would get a fresh kit is refused; one inheriting the default is not", async () => {
    await prisma.brandKit.createMany({
      data: Array.from({ length: BRAND_KIT_ORGANIZATION_LIMIT }, (_, index) => ({
        name: `Kit ${index}`,
        organizationId,
        styling: { allowStyleOverwrite: true },
      })),
    });

    await expect(newWorkspace(organizationId, "Germany")).rejects.toBeInstanceOf(BrandKitLimitReachedError);
    expect(await prisma.workspace.count({ where: { organizationId } })).toBe(0);
    expect(await prisma.brandKit.count({ where: { organizationId } })).toBe(BRAND_KIT_ORGANIZATION_LIMIT);

    const kit = await prisma.brandKit.findFirstOrThrow({ where: { organizationId }, select: { id: true } });
    await prisma.organization.update({ where: { id: organizationId }, data: { defaultBrandKitId: kit.id } });
    const germany = await newWorkspace(organizationId, "Germany");
    expect(germany.freshBrandKit).toBeNull();
    expect(await kitOf(germany.id)).toBe(kit.id);
  });

  test("a kit of another organization can't become the Organization default kit", async () => {
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await newWorkspace(other, "Elsewhere");

    await expect(setOrganizationDefaultBrandKit(organizationId, await kitOf(elsewhere.id))).rejects.toThrow(
      BrandKitNotFoundError
    );
    expect(
      (await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } })).defaultBrandKitId
    ).toBeNull();
  });
});
