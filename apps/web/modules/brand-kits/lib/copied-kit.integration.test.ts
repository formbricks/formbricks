import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

// The copy's name suffix is translated from the request's locale; there is no request here.
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

/**
 * ENG-7664 (ADR-0067) against a real PostgreSQL and SpiceDB: a survey copied to another workspace keeps
 * its kit where the kit is available, and otherwise gets the target's Workspace default kit.
 */

const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Appliances" } });
  // The brand kit triggers give each new workspace a fresh kit named after it, available only there.
  const workspace = (name: string) =>
    prisma.workspace.create({
      data: { name, organizationId: organization.id },
      select: { defaultBrandKitId: true, id: true },
    });
  const germany = await workspace("Germany");
  const sweden = await workspace("Sweden");
  await prisma.brandKit.update({ where: { id: sweden.defaultBrandKitId }, data: { name: "Electrolux" } });

  const aeg = await prisma.brandKit.create({
    data: {
      availability: "workspaces",
      name: "AEG",
      organizationId: organization.id,
      workspaces: { create: { workspaceId: germany.id } },
    },
  });
  const everywhere = await prisma.brandKit.create({
    data: { availability: "all", name: "Everywhere", organizationId: organization.id },
  });

  const owner = await prisma.user.create({ data: { email: "owner@copied-kit.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });

  const result = await drainAuthzedOutbox();
  expect(result).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });

  const survey = (brandKitId: string) =>
    prisma.survey.create({
      data: {
        name: "Dishwasher feedback",
        workspaceId: germany.id,
        brandKitId,
        styling: { brandColor: { light: "#ff0000" } },
      },
      select: { id: true },
    });

  return { aeg: aeg.id, everywhere: everywhere.id, germany, owner: owner.id, survey, sweden };
};

const storedCopy = (id: string) =>
  prisma.survey.findUniqueOrThrow({ where: { id }, select: { brandKitId: true, styling: true } });

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

describe("copied surveys keep a brand kit they can use (ADR-0067)", () => {
  test("a survey whose kit isn't available in the target gets the target's default kit, and says so", async () => {
    const s = await seed();
    const source = await s.survey(s.aeg);

    const copy = await copySurveyToOtherWorkspace(s.germany.id, source.id, s.sweden.id, s.owner);

    expect(copy.brandKitNotice).toEqual({
      kitName: "AEG",
      workspaceName: "Sweden",
      fallbackKitName: "Electrolux",
    });
    // Survey-level styling is copied as-is.
    expect(await storedCopy(copy.id)).toEqual({
      brandKitId: s.sweden.defaultBrandKitId,
      styling: { brandColor: { light: "#ff0000" } },
    });
  });

  test("a survey whose kit is available in the target keeps it", async () => {
    const s = await seed();
    const source = await s.survey(s.everywhere);

    const copy = await copySurveyToOtherWorkspace(s.germany.id, source.id, s.sweden.id, s.owner);

    expect(copy).not.toHaveProperty("brandKitNotice");
    expect((await storedCopy(copy.id)).brandKitId).toBe(s.everywhere);
  });

  test("a copy re-checks the kit inside its transaction, so a narrowing SpiceDB hasn't seen yet refuses it", async () => {
    const s = await seed();
    const source = await s.survey(s.everywhere);
    // Narrowed away from Sweden in the database; the outbox is not drained, so SpiceDB still allows it.
    await prisma.brandKit.update({
      where: { id: s.everywhere },
      data: { availability: "workspaces", workspaces: { create: { workspaceId: s.germany.id } } },
    });

    await expect(
      copySurveyToOtherWorkspace(s.germany.id, source.id, s.sweden.id, s.owner)
    ).rejects.toBeInstanceOf(BrandKitNotUsableError);
    expect(await prisma.survey.count({ where: { workspaceId: s.sweden.id } })).toBe(0);
  });

  test("a duplicate in the kit's own workspace keeps the kit", async () => {
    const s = await seed();
    const source = await s.survey(s.aeg);

    const copy = await copySurveyToOtherWorkspace(s.germany.id, source.id, s.germany.id, s.owner);

    expect(copy).not.toHaveProperty("brandKitNotice");
    expect((await storedCopy(copy.id)).brandKitId).toBe(s.aeg);
  });
});
