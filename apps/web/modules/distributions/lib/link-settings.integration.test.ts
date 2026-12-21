import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { seedInviteSurvey } from "@/integration/survey-invite-fixture";
import { updateDistributionLinkSettings } from "./link-settings";

/**
 * Saving a Link's settings (spec "Migration and rolling upgrade"): for one minor release, the Survey link's
 * settings are also written back to the survey's old columns, which the previous release's pods and a
 * rollback read.
 */

beforeEach(async () => {
  await resetDb();
});

const surveyLinkOf = (surveyId: string) =>
  prisma.distribution.findFirstOrThrow({ where: { surveyId, isSurveyLink: true } });

const surveyColumns = (surveyId: string) =>
  prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: {
      pin: true,
      isVerifyEmailEnabled: true,
      recaptcha: true,
      metadata: true,
      slug: true,
      singleUse: true,
    },
  });

const save = (
  distributionId: string,
  workspaceId: string,
  settings: Parameters<typeof updateDistributionLinkSettings>[0]["settings"]
) =>
  prisma.$transaction((tx) => updateDistributionLinkSettings({ tx, distributionId, workspaceId, settings }));

describe("saving the Survey link", () => {
  test("writes every changed setting back to the survey's columns", async () => {
    const { surveyId, workspaceId } = await seedInviteSurvey();
    await prisma.survey.update({
      where: { id: surveyId },
      data: { singleUse: { enabled: false, isEncrypted: false, heading: "Already answered" } },
    });
    const surveyLink = await surveyLinkOf(surveyId);
    const shareCard = { title: { default: "Tell us" } };

    await save(surveyLink.id, workspaceId, {
      pin: "4321",
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: true, threshold: 0.5 },
      metadata: shareCard,
      slug: "tell-us",
      access: "invite_only",
    });

    expect(await surveyColumns(surveyId)).toEqual({
      pin: "4321",
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: true, threshold: 0.5 },
      metadata: shareCard,
      slug: "tell-us",
      // "Only people with an invite" is single-use on for the previous release; the rest of the JSON stays.
      singleUse: { enabled: true, isEncrypted: false, heading: "Already answered" },
    });
    expect(await surveyLinkOf(surveyId)).toMatchObject({
      pin: "4321",
      isVerifyEmailEnabled: true,
      slug: "tell-us",
      access: "invite_only",
    });
  });

  test("leaves the survey's other link settings as they are", async () => {
    const { surveyId, workspaceId } = await seedInviteSurvey({ pin: "1234" });
    const surveyLink = await surveyLinkOf(surveyId);

    await save(surveyLink.id, workspaceId, { access: "anyone", isVerifyEmailEnabled: true });

    expect(await surveyColumns(surveyId)).toMatchObject({
      pin: "1234",
      isVerifyEmailEnabled: true,
      singleUse: { enabled: false },
    });
  });
});

describe("saving another Link", () => {
  test("changes only that Link, never the survey", async () => {
    const { surveyId, workspaceId } = await seedInviteSurvey({ pin: "1234" });
    const newsletter = await prisma.distribution.create({
      data: { name: "Newsletter", type: "link", status: "active", surveyId, workspaceId },
    });

    await save(newsletter.id, workspaceId, { pin: "9999", access: "invite_only" });

    expect(await prisma.distribution.findUniqueOrThrow({ where: { id: newsletter.id } })).toMatchObject({
      pin: "9999",
      access: "invite_only",
    });
    expect(await surveyColumns(surveyId)).toMatchObject({ pin: "1234", singleUse: { enabled: false } });
    expect(await surveyLinkOf(surveyId)).toMatchObject({ pin: "1234", access: "anyone" });
  });

  test("a Link of another workspace is not found", async () => {
    const { surveyId } = await seedInviteSurvey();
    const other = await seedInviteSurvey();
    const surveyLink = await surveyLinkOf(surveyId);

    await expect(save(surveyLink.id, other.workspaceId, { pin: "0000" })).rejects.toThrow(
      ResourceNotFoundError
    );
    expect(await surveyColumns(surveyId)).toMatchObject({ pin: null });
  });
});
