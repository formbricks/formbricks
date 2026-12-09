import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import {
  getBrandKitEmailSource,
  getOrganizationDefaultBrandKitEmailSource,
  getSurveyBrandKitEmailSource,
  getUsableBrandKitEmailSources,
  getWorkspaceDefaultBrandKitEmailSource,
} from "./email-source";

/**
 * ENG-7911: what server code building an email reads of a kit (ADR 0098): its survey look, which the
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
      },
    };
    expect(await getBrandKitEmailSource(kitId)).toEqual(expected);
    expect(await getSurveyBrandKitEmailSource(survey.id)).toEqual(expected);
    expect(await getWorkspaceDefaultBrandKitEmailSource(germany.id)).toEqual(expected);
    expect(await getOrganizationDefaultBrandKitEmailSource(organizationId)).toEqual(expected);
  });

  test("an unknown kit, or an organization without a default kit, reads as null; an unknown survey or workspace throws", async () => {
    expect(await getBrandKitEmailSource("clkit00000000000000000000")).toBeNull();
    expect(await getOrganizationDefaultBrandKitEmailSource(organizationId)).toBeNull();
    await expect(getSurveyBrandKitEmailSource("clsrv00000000000000000000")).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
    await expect(getWorkspaceDefaultBrandKitEmailSource("clwsp00000000000000000000")).rejects.toBeInstanceOf(
      ResourceNotFoundError
    );
  });

  test("a Send email step's kits read only when available in its workspace (ADR 0096)", async () => {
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
    const elsewhere = await createWorkspace(
      (await prisma.organization.create({ data: { name: "Other" } })).id,
      { name: "Elsewhere" },
      { workspaceLimit: null }
    );

    const usable = await getUsableBrandKitEmailSources(germany.id, [
      germany.defaultBrandKitId!,
      everywhere.id,
      narrowedToAustria.id,
      elsewhere.defaultBrandKitId!,
      "clkit00000000000000000000",
    ]);

    expect([...usable.keys()].sort()).toEqual([germany.defaultBrandKitId, everywhere.id].sort());
    expect(usable.get(germany.defaultBrandKitId!)?.email.footer).toBeNull();
  });
});
