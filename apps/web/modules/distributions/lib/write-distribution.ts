import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { SURVEY_CLOSED_ERROR_CODE } from "@formbricks/types/errors";
import { type TSurvey, ZSurveyRecaptcha } from "@formbricks/types/surveys/types";
import { responses } from "@/app/lib/api/response";

const selectWriteDistribution = {
  id: true,
  isSurveyLink: true,
  status: true,
  access: true,
  pin: true,
  isVerifyEmailEnabled: true,
  recaptcha: true,
  finishLater: true,
} satisfies Prisma.DistributionSelect;

export type TWriteDistribution = Prisma.DistributionGetPayload<{ select: typeof selectWriteDistribution }>;

/**
 * The distribution a display, response or upload is checked against and stored under, or why it is
 * refused. `distribution` is null on an app survey, which has none.
 */
export type TWriteDistributionCheck =
  | { refused: false; distribution: TWriteDistribution | null }
  | { refused: true };

/**
 * The distribution a write goes through (ADR 0113), checked: it must be one of this survey's and Active.
 * On a link survey a write that names none (older survey bundles and embeds, personal links) counts
 * under the Survey link, which is checked the same way. Distributions
 * exist only on link surveys, so on an app survey none is stored and one that is named is refused.
 *
 * Refused, never dropped like a creative: pausing a distribution must stop the people halfway through it.
 * A link survey with no Survey link can't happen (the `distribution_survey_link` trigger makes one); if it
 * did, the write is stored with none and the survey's own settings apply, as before distributions.
 */
export const checkWriteDistribution = async ({
  survey,
  distributionId,
}: {
  survey: Pick<TSurvey, "id" | "type">;
  distributionId: string | null | undefined;
}): Promise<TWriteDistributionCheck> => {
  if (survey.type !== "link") {
    return distributionId ? { refused: true } : { refused: false, distribution: null };
  }

  const distribution = await prisma.distribution.findFirst({
    where: distributionId
      ? { id: distributionId, surveyId: survey.id }
      : { surveyId: survey.id, isSurveyLink: true },
    select: selectWriteDistribution,
  });
  if (!distribution) {
    return distributionId ? { refused: true } : { refused: false, distribution: null };
  }
  return distribution.status === "active" ? { refused: false, distribution } : { refused: true };
};

/**
 * The check for a save to a stored response: the distribution it was created through decides, and the
 * browser may only repeat it. A response stored without one (before the backfill reached it) is its
 * Survey link's. An invite's response ignores what the browser sends (ADR 0113).
 */
export const checkStoredResponseDistribution = async ({
  survey,
  responseId,
  sentDistributionId,
  viaSurveyInvite,
}: {
  survey: Pick<TSurvey, "id" | "type">;
  responseId: string;
  sentDistributionId: string | null | undefined;
  viaSurveyInvite: boolean;
}): Promise<TWriteDistributionCheck> => {
  const stored = await prisma.response.findUnique({
    where: { id: responseId },
    select: { distributionId: true },
  });
  const check = await checkWriteDistribution({ survey, distributionId: stored?.distributionId });
  if (check.refused || viaSurveyInvite || !sentDistributionId) return check;
  return sentDistributionId === check.distribution?.id ? check : { refused: true };
};

/** The answer to a refused distribution: 403, which the survey treats as final (404 would be retried). */
export const distributionRefusedResponse = (surveyId: string): Response =>
  responses.forbiddenResponse("Distribution is not accepting submissions", true, {
    surveyId,
    code: SURVEY_CLOSED_ERROR_CODE,
  });

/**
 * A Link set to "Only people with an invite" takes no response or upload without one. The Survey link's
 * setting is its survey's single-use links, which the single-use check enforces.
 */
export const isInviteOnlyWithoutInvite = (distribution: TWriteDistribution | null): boolean =>
  distribution !== null && !distribution.isSurveyLink && distribution.access === "invite_only";

/**
 * The same for a save to a stored response, so turning a Link invite-only stops the people halfway through
 * it. On the Survey link a response made through a single-use link carries that link's ID and may go on.
 */
export const isStoredResponseShutOutByInviteOnly = (
  distribution: TWriteDistribution | null,
  response: { singleUseId?: string | null }
): boolean => distribution?.access === "invite_only" && !(distribution.isSurveyLink && response.singleUseId);

export const inviteOnlyRefusedResponse = (surveyId: string): Response =>
  responses.forbiddenResponse("Only people with an invite can answer through this link", true, {
    surveyId,
    code: SURVEY_CLOSED_ERROR_CODE,
  });

/**
 * The survey as the write's distribution sets its gates: the PIN, email verification and reCAPTCHA are
 * each Link's own (ADR 0116). With no distribution (an app survey), the survey's own.
 */
export const withDistributionGates = <
  TGatedSurvey extends Pick<TSurvey, "pin" | "isVerifyEmailEnabled" | "recaptcha">,
>(
  survey: TGatedSurvey,
  distribution: TWriteDistribution | null
): TGatedSurvey => {
  if (!distribution) return survey;
  const recaptcha = ZSurveyRecaptcha.safeParse(distribution.recaptcha);
  return {
    ...survey,
    pin: distribution.pin,
    isVerifyEmailEnabled: distribution.isVerifyEmailEnabled,
    recaptcha: recaptcha.success ? recaptcha.data : null,
  };
};

/** The Link a PIN or verify-email token must name: none on an app survey, where the survey's apply. */
export const getGateLink = (distribution: TWriteDistribution | null) =>
  distribution ? { id: distribution.id, isSurveyLink: distribution.isSurveyLink } : undefined;
