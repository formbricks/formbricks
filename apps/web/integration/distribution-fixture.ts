import { prisma } from "@formbricks/database";
import type { TInviteFixture } from "@/integration/survey-invite-fixture";

/**
 * Distributions on a fixture survey, for the display and response write tests (spec "Testing Decisions",
 * seam 2). A link survey gets its Survey link from the `distribution_survey_link` trigger, so the tests
 * only add other Links.
 */

/** The Survey link the trigger gave the survey. */
export const getSurveyLinkId = async (surveyId: string): Promise<string> =>
  (
    await prisma.distribution.findFirstOrThrow({
      where: { surveyId, isSurveyLink: true },
      select: { id: true },
    })
  ).id;

export const seedDistribution = async (
  { surveyId, workspaceId }: Pick<TInviteFixture, "surveyId" | "workspaceId">,
  data: {
    type?: "link" | "qr_code" | "social_post" | "website_embed" | "email_embed";
    status?: "draft" | "active" | "paused" | "archived";
    access?: "anyone" | "invite_only";
    pin?: string | null;
    isVerifyEmailEnabled?: boolean;
  } = {}
): Promise<string> =>
  (
    await prisma.distribution.create({
      data: {
        name: "Newsletter",
        type: data.type ?? "link",
        status: data.status ?? "active",
        access: data.access ?? "anyone",
        pin: data.pin ?? null,
        isVerifyEmailEnabled: data.isVerifyEmailEnabled ?? false,
        surveyId,
        workspaceId,
      },
      select: { id: true },
    })
  ).id;

export const setDistributionStatus = (id: string, status: "active" | "paused" | "archived") =>
  prisma.distribution.update({ where: { id }, data: { status } });

/** The distribution a response or a display is stored under. */
export const storedResponseDistributionId = async (responseId: string) =>
  (
    await prisma.response.findUniqueOrThrow({
      where: { id: responseId },
      select: { distributionId: true },
    })
  ).distributionId;

export const storedDisplaySource = async (displayId: string) =>
  (await prisma.display.findUniqueOrThrow({ where: { id: displayId }, select: { source: true } })).source;

export const storedDisplayDistributionId = async (displayId: string) =>
  (
    await prisma.display.findUniqueOrThrow({
      where: { id: displayId },
      select: { distributionId: true },
    })
  ).distributionId;
