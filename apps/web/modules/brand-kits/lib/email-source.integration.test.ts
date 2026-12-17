import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import {
  getOrganizationDefaultBrandKitEmailSource,
  getSurveyBrandKitEmailSource,
  getUsableBrandKitEmailSources,
  getWorkspaceDefaultBrandKitEmailSource,
} from "./email-source";

/**
 * ENG-7911: what server code building an email reads of a kit (ADR 0099): its survey look, which the
 * email style follows, and the email style with every field named. Against real PostgreSQL.
 */
describe("brand kit email sources", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("a survey's, a workspace's default and the organization's default kit each read with their email style", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kitId = germany.defaultBrandKitId!;
    await prisma.brandKit.update({
      where: { id: kitId },
      data: {
        name: "AEG",
        styling: { allowStyleOverwrite: true, brandColor: { light: "#cc0000" } },
        logo: { url: "https://cdn.example.com/aeg.png" },
        email: { logo: { type: "none" }, canvasText: "#111111", brand: "not a color" },
      },
    });
    await prisma.organization.update({ where: { id: organizationId }, data: { defaultBrandKitId: kitId } });
    const survey = await prisma.survey.create({
      data: { name: "NPS", workspaceId: germany.id, brandKitId: kitId },
      select: { id: true },
    });

    const expected = {
      id: kitId,
      name: "AEG",
      styling: { allowStyleOverwrite: true, brandColor: { light: "#cc0000" } },
      logo: { url: "https://cdn.example.com/aeg.png" },
      email: {
        logo: { type: "none" },
        brand: null,
        brandText: null,
        cardBackground: null,
        cardText: null,
        canvasBackground: null,
        canvasText: "#111111",
        footer: null,
        font: null,
      },
    };
    expect(await getSurveyBrandKitEmailSource(survey.id)).toEqual(expected);
    expect(await getWorkspaceDefaultBrandKitEmailSource(germany.id)).toEqual(expected);
    expect(await getOrganizationDefaultBrandKitEmailSource(organizationId)).toEqual(expected);
  });

  test("an organization without a default kit reads as null; an unknown survey or workspace throws", async () => {
    expect(await getOrganizationDefaultBrandKitEmailSource(organizationId)).toBeNull();
    await expect(getSurveyBrandKitEmailSource("clsrv00000000000000000000")).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
    await expect(getWorkspaceDefaultBrandKitEmailSource("clwsp00000000000000000000")).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
  });

  test("a Send email step's kits read only when available in its workspace (ADR 0097)", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const everywhere = await prisma.brandKit.create({
      data: { organizationId, name: "Electrolux", availability: "all" },
    });
    const narrowedToAustria = await prisma.brandKit.create({
      data: {
        organizationId,
        name: "AEG",
        availability: "workspaces",
        workspaces: { create: { workspaceId: austria.id } },
      },
    });
    const otherOrganizationId = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(
      otherOrganizationId,
      { name: "Elsewhere" },
      { workspaceLimit: null }
    );
    // Available everywhere in its own organization: only the organization filter keeps it out.
    const otherOrganizationsKit = await prisma.brandKit.create({
      data: { organizationId: otherOrganizationId, name: "Foreign", availability: "all" },
    });

    const usable = await getUsableBrandKitEmailSources(germany.id, [
      germany.defaultBrandKitId!,
      everywhere.id,
      narrowedToAustria.id,
      elsewhere.defaultBrandKitId!,
      otherOrganizationsKit.id,
      "clkit00000000000000000000",
    ]);

    expect([...usable.keys()].sort((a, b) => a.localeCompare(b))).toEqual(
      [germany.defaultBrandKitId, everywhere.id].sort((a, b) => String(a).localeCompare(String(b)))
    );
    expect(usable.get(germany.defaultBrandKitId!)?.email.footer).toBeNull();
  });
});
