import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { seedDistribution } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { updateDistributionLinkSettings } from "@/modules/distributions/lib/link-settings";
import { exportFormbricksFile } from "@/modules/survey/formbricks-file/export";
import { createSurveyFromFormbricksFile } from "@/modules/survey/formbricks-file/import";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

// The copy's and the import's names are translated from the request's locale; there is no request here.
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

/**
 * ENG-8355 against real PostgreSQL: a copied, duplicated or imported link survey gets one fresh Survey link.
 * Only the Survey link's settings come along; the source's other distributions stay behind, and the copy
 * says so.
 */

const SHARE_CARD = { title: { default: "Tell us" }, description: { default: "Two minutes" } };

const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Appliances" } });
  const workspace = (name: string) =>
    prisma.workspace.create({ data: { name, organizationId: organization.id }, select: { id: true } });
  const germany = await workspace("Germany");
  const sweden = await workspace("Sweden");
  const owner = await prisma.user.create({
    data: { email: "owner@survey-copy-distributions.test", name: "Owner", emailVerified: true },
  });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  expect(await drainAuthzedOutbox()).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });

  // A link survey whose Survey link has every setting a Link can have, set the way the Link editor sets them.
  const source = await prisma.survey.create({
    data: {
      name: "Dishwasher feedback",
      type: "link",
      status: "inProgress",
      workspaceId: germany.id,
      blocks: [
        {
          id: "clbk1234567890123456789099",
          name: "Main Block",
          elements: [
            {
              id: "noise",
              type: "openText",
              headline: { default: "How loud is it?" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
    },
    select: { id: true },
  });
  const surveyLink = await prisma.distribution.findFirstOrThrow({
    where: { surveyId: source.id, isSurveyLink: true },
    select: { id: true },
  });
  await prisma.$transaction((tx) =>
    updateDistributionLinkSettings({
      tx,
      distributionId: surveyLink.id,
      workspaceId: germany.id,
      settings: {
        access: "invite_only",
        pin: "4321",
        isVerifyEmailEnabled: true,
        metadata: SHARE_CARD,
        slug: "dishwasher",
      },
    })
  );

  return {
    organizationId: organization.id,
    germany: germany.id,
    sweden: sweden.id,
    owner: owner.id,
    source: source.id,
  };
};

const storedDistributions = (surveyId: string) =>
  prisma.distribution.findMany({
    where: { surveyId },
    select: {
      isSurveyLink: true,
      type: true,
      status: true,
      access: true,
      pin: true,
      isVerifyEmailEnabled: true,
      metadata: true,
      slug: true,
    },
  });

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

describe("copying a link survey (ENG-8355)", () => {
  test("a copy to another workspace gets one Survey link with the source's settings, and no other distributions", async () => {
    const s = await seed();
    await seedDistribution({ surveyId: s.source, workspaceId: s.germany }, { pin: "9999" });
    await seedDistribution({ surveyId: s.source, workspaceId: s.germany }, { type: "qr_code" });

    const copy = await copySurveyToOtherWorkspace(s.germany, s.source, s.sweden, s.owner);

    // The pretty URL stays with the source: it is unique across the instance.
    expect(await storedDistributions(copy.id)).toEqual([
      {
        isSurveyLink: true,
        type: "link",
        status: "active",
        access: "invite_only",
        pin: "4321",
        isVerifyEmailEnabled: true,
        metadata: SHARE_CARD,
        slug: null,
      },
    ]);
    expect(copy.distributionNotice).toBe("survey_link_only");
    // The source keeps all three.
    expect(await prisma.distribution.count({ where: { surveyId: s.source } })).toBe(3);
  });

  test("a duplicate in the same workspace leaves the source's other distributions behind, and says so", async () => {
    const s = await seed();
    await seedDistribution({ surveyId: s.source, workspaceId: s.germany }, { status: "archived" });

    const copy = await copySurveyToOtherWorkspace(s.germany, s.source, s.germany, s.owner);

    expect(await storedDistributions(copy.id)).toMatchObject([
      { isSurveyLink: true, access: "invite_only", pin: "4321" },
    ]);
    expect(copy.distributionNotice).toBe("survey_link_only");
  });

  test("a copy of a survey that has only its Survey link says nothing about distributions", async () => {
    const s = await seed();

    const copy = await copySurveyToOtherWorkspace(s.germany, s.source, s.sweden, s.owner);

    expect(await storedDistributions(copy.id)).toHaveLength(1);
    expect(copy).not.toHaveProperty("distributionNotice");
  });

  test.each([
    ["switched off", { enabled: false, duration: "24h" }],
    ["on with another time", { enabled: true, duration: "1m" }],
    ["empty, from before the setting", null],
  ] as const)("a copy keeps the source's Finish later: %s (ENG-8571)", async (_case, finishLater) => {
    const s = await seed();
    await prisma.distribution.updateMany({
      where: { surveyId: s.source, isSurveyLink: true },
      data: { finishLater: finishLater ?? Prisma.DbNull },
    });

    const copy = await copySurveyToOtherWorkspace(s.germany, s.source, s.sweden, s.owner);

    expect(
      await prisma.distribution.findMany({ where: { surveyId: copy.id }, select: { finishLater: true } })
    ).toEqual([{ finishLater }]);
  });
});

describe("exporting and importing a link survey (ENG-8355)", () => {
  test("the file carries no distributions, and the imported survey gets its own fresh Survey link", async () => {
    const s = await seed();
    await seedDistribution({ surveyId: s.source, workspaceId: s.germany });
    const survey = transformPrismaSurvey(
      await prisma.survey.findUniqueOrThrow({ where: { id: s.source }, select: selectSurvey })
    );

    const file = await exportFormbricksFile({
      survey,
      visibility: {
        actorContext: { enforced: false, isOrganizationAdmin: true, kind: "user", userId: s.owner },
        gates: { entitled: false, ready: false },
        ownerName: "Owner",
      },
    });
    expect(JSON.stringify(file)).not.toMatch(/4321|dishwasher|Tell us/);

    const { survey: imported } = await createSurveyFromFormbricksFile({
      body: { survey: file.survey, references: file.references },
      workspaceId: s.sweden,
      organizationId: s.organizationId,
      authentication: { user: { id: s.owner } } as never,
      requestId: "req_import",
    });

    expect(await storedDistributions(imported.id)).toEqual([
      {
        isSurveyLink: true,
        type: "link",
        status: "active",
        access: "anyone",
        pin: null,
        isVerifyEmailEnabled: false,
        metadata: {},
        slug: null,
      },
    ]);
  });
});
