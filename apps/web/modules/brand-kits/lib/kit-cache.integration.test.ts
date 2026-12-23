import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { brandKitWorkspaceIdBatches } from "./kit-cache";

const newWorkspace = (organizationId: string, name: string) =>
  createWorkspace(organizationId, { name }, { workspaceLimit: null });

const collect = async (brandKitId: string): Promise<string[]> => {
  const ids: string[] = [];
  for await (const batch of brandKitWorkspaceIdBatches(brandKitId)) ids.push(...batch);
  return ids;
};

/**
 * Which workspaces a change to a kit limited to selected workspaces reaches, read from PostgreSQL: those it
 * is available in, whose default it is, and whose surveys or Pop-ups use it (ADR 0109), none other.
 */
describe("brandKitWorkspaceIdBatches", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("reaches the workspaces that select the kit, default to it, or whose surveys or Pop-ups use it", async () => {
    const selecting = await newWorkspace(organizationId, "Selecting");
    const defaulting = await newWorkspace(organizationId, "Defaulting");
    const surveying = await newWorkspace(organizationId, "Surveying");
    const popupOnly = await newWorkspace(organizationId, "Pop-up only");
    await newWorkspace(organizationId, "Unrelated");
    const kit = await prisma.brandKit.create({
      data: {
        organizationId,
        name: "AEG",
        styling: {},
        availability: "workspaces",
        workspaces: { create: { workspaceId: selecting.id } },
      },
    });
    await prisma.workspace.update({ where: { id: defaulting.id }, data: { defaultBrandKitId: kit.id } });
    await prisma.survey.create({ data: { name: "NPS", workspaceId: surveying.id, brandKitId: kit.id } });
    await prisma.creative.create({
      data: {
        name: "Spring sale",
        type: "popup",
        workspaceId: popupOnly.id,
        content: {},
        styling: {},
        brandKitId: kit.id,
      },
    });

    const reached = await collect(kit.id);

    expect(new Set(reached)).toEqual(new Set([selecting.id, defaulting.id, surveying.id, popupOnly.id]));
  });
});
