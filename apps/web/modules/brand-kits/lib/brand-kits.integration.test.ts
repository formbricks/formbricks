import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createSurvey } from "@/lib/survey/service";
import { getWorkspace } from "@/lib/workspace/service";
import { getWorkspaceCustomCssRecord } from "@/modules/custom-css/lib/service";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { createWorkspace, updateWorkspace } from "@/modules/workspaces/settings/lib/workspace";

/**
 * Brand kits (ENG-7660, ADR-0065) against real PostgreSQL: which kit a new workspace and a new survey get,
 * and that the Appearance page's theme and logo editors edit the Workspace default kit. The upgrade from
 * workspace themes has its own test next to the migration.
 */
const kitOf = (workspaceId: string) =>
  prisma.workspace
    .findUniqueOrThrow({ where: { id: workspaceId }, select: { defaultBrandKit: true } })
    .then((workspace) => workspace.defaultBrandKit);

const availableIn = async (brandKitId: string) =>
  (
    await prisma.brandKitWorkspace.findMany({
      where: { brandKitId },
      select: { workspaceId: true },
      orderBy: { workspaceId: "asc" },
    })
  ).map((row) => row.workspaceId);

describe("brand kits", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("a new workspace gets a fresh kit with Formbricks' default styling when there is no Organization default kit", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });

    const kit = await kitOf(workspace.id);
    expect(kit).toMatchObject({
      name: "Germany",
      organizationId,
      styling: { allowStyleOverwrite: true, pageFont: true },
      logo: null,
      customCss: null,
      availability: "workspaces",
    });
    expect(await availableIn(kit.id)).toEqual([workspace.id]);
    expect(workspace).toMatchObject({ defaultBrandKitId: kit.id, styling: kit.styling, logo: null });
  });

  test("a new workspace gets the Organization default kit and is added to its availability", async () => {
    const first = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kit = await kitOf(first.id);
    await prisma.organization.update({ where: { id: organizationId }, data: { defaultBrandKitId: kit.id } });

    const second = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });

    expect((await kitOf(second.id)).id).toBe(kit.id);
    expect(await availableIn(kit.id)).toEqual([first.id, second.id].sort());
    expect(await prisma.brandKit.count({ where: { organizationId } })).toBe(1);
  });

  test("a new survey starts with the Workspace default kit", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });

    const survey = await createSurvey(
      workspace.id,
      {
        name: "NPS",
        type: "link",
        blocks: [
          {
            id: "clbk1234567890123456789099",
            name: "Main Block",
            elements: [
              {
                id: "improve",
                type: "openText",
                headline: { default: "What should we improve?" },
                required: true,
                inputType: "text",
                charLimit: { enabled: false },
              },
            ],
          },
        ] as never,
      },
      {
        creationFacts: { ownerId: null, visibility: "workspace" },
        targetingActor: { enforced: false, kind: "apiKey" },
      }
    );

    const { brandKitId } = await prisma.survey.findUniqueOrThrow({
      where: { id: survey.id },
      select: { brandKitId: true },
    });
    expect(brandKitId).toBe(workspace.defaultBrandKitId);
  });

  test("editing the theme and logo on the Appearance page edits the Workspace default kit its surveys use", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const survey = await prisma.survey.create({ data: { name: "NPS", workspaceId: workspace.id } });
    const styling = { allowStyleOverwrite: false, brandColor: { light: "#0f766e" } };
    const logo = { url: "https://cdn.example.com/logo.png", bgColor: "#ffffff" };

    const updated = await updateWorkspace(workspace.id, {
      styling,
      logo,
      expectedUpdatedAt: workspace.updatedAt,
    });

    expect(updated).toMatchObject({ styling, logo });
    const { brandKit } = await prisma.survey.findUniqueOrThrow({
      where: { id: survey.id },
      select: { brandKit: { select: { styling: true, logo: true } } },
    });
    expect(brandKit).toEqual({ styling, logo });
    expect(await getWorkspace(workspace.id)).toMatchObject({ styling, logo });
  });

  test("a link survey renders with its own kit, not its workspace's default kit", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    await prisma.organization.update({
      where: { id: organizationId },
      data: { billing: { create: { limits: { workspaces: 3, monthly: { responses: 1000 } } } } },
    });
    const aeg = await prisma.brandKit.create({
      data: {
        name: "AEG",
        organizationId,
        styling: { allowStyleOverwrite: false, brandColor: { light: "#b91c1c" } },
        logo: { url: "https://cdn.example.com/aeg.png" },
      },
    });
    const survey = await prisma.survey.create({
      data: { name: "NPS", workspaceId: workspace.id, brandKitId: aeg.id },
    });

    const context = await getWorkspaceContextForLinkSurvey(workspace.id, survey.brandKitId);

    expect(context.workspace).toMatchObject({ styling: aeg.styling, logo: aeg.logo });
  });

  test("the workspace custom CSS is the Workspace default kit's", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const css = { light: { source: ".a{}", compiled: ".a{}" }, dark: null, processorVersion: 1 };
    await prisma.brandKit.update({ where: { id: workspace.defaultBrandKitId }, data: { customCss: css } });

    expect(await getWorkspaceCustomCssRecord(workspace.id)).toEqual({ customCss: css, previous: null });
  });

  test("a logo save from a stale page is refused after a theme save", async () => {
    const workspace = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    await updateWorkspace(workspace.id, { styling: { allowStyleOverwrite: true, roundness: 4 } });

    await expect(
      updateWorkspace(workspace.id, {
        logo: { url: "https://cdn.example.com/logo.png" },
        expectedUpdatedAt: workspace.updatedAt,
      })
    ).rejects.toThrow(/changed somewhere else/);
  });
});
