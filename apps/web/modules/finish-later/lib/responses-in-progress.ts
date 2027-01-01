import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { decideSurveyInviteAccess } from "@/modules/survey-invites/lib/gate";
import { getDistributionPauseReason } from "@/modules/survey/lib/survey-link";
import { isLinkSurveyOpenForResponses } from "@/modules/survey/link/lib/public-access";
import { isAppSurveyOpenForResponses, isResponseInProgress, readFinishLater } from "./in-progress";

/** Without Finish later, how long after its last change an unfinished response may still be being answered. */
const RECENT_CHANGE_MS = 5 * 60 * 1000;

const surveySelect = {
  id: true,
  workspaceId: true,
  type: true,
  status: true,
  archivedAt: true,
  finishLater: true,
  // The Link of an invite that names none (ADR 0116).
  distributions: { where: { isSurveyLink: true }, select: { status: true }, take: 1 },
} satisfies Prisma.SurveySelect;

const responseSelect = {
  id: true,
  finished: true,
  updatedAt: true,
  lastAnsweredAt: true,
  continueKeyHash: true,
  distribution: { select: { status: true, access: true, finishLater: true } },
  invite: {
    select: {
      id: true,
      surveyId: true,
      workspaceId: true,
      openedAt: true,
      startedAt: true,
      completedAt: true,
      revokedAt: true,
      expiresAt: true,
      distribution: { select: { status: true } },
    },
  },
} satisfies Prisma.ResponseSelect;

type TSurvey = Prisma.SurveyGetPayload<{ select: typeof surveySelect }>;
type TResponse = Prisma.ResponseGetPayload<{ select: typeof responseSelect }>;

/** The Finish later setting that applies to the response, and whether its survey takes answers from it now. */
const getFinishLaterState = (survey: TSurvey, { distribution }: TResponse) => {
  if (survey.type === "app") {
    return {
      finishLater: readFinishLater(survey.finishLater),
      isOpen: isAppSurveyOpenForResponses(survey),
    };
  }
  return {
    finishLater: readFinishLater(distribution?.finishLater),
    isOpen:
      isLinkSurveyOpenForResponses(survey) &&
      distribution !== null &&
      getDistributionPauseReason(distribution.status) === null &&
      distribution.access !== "invite_only",
  };
};

const isInProgress = (survey: TSurvey, response: TResponse, now: Date): boolean => {
  if (response.invite) {
    const access = decideSurveyInviteAccess({
      intent: "open",
      invite: { ...response.invite, response },
      survey,
      link: response.invite.distribution ?? survey.distributions[0] ?? null,
      now,
    });
    return access.decision === "allow";
  }

  const { finishLater, isOpen } = getFinishLaterState(survey, response);
  // No browser can continue a response without a key (a single-use link, a mobile app), so the setting
  // doesn't apply to it.
  if (finishLater?.enabled && response.continueKeyHash) {
    return isResponseInProgress({ response, finishLater, isOpen, now });
  }
  return !response.finished && now.getTime() - response.updatedAt.getTime() < RECENT_CHANGE_MS;
};

/**
 * Whether the respondent of at least one of these responses could still finish it: what a delete warns about.
 * The caller checks access to the survey; an ID that isn't one of its responses counts as not in progress.
 */
export const hasResponseInProgress = async ({
  surveyId,
  responseIds,
}: {
  surveyId: string;
  responseIds: string[];
}): Promise<boolean> => {
  const [survey, unfinished] = await Promise.all([
    prisma.survey.findUnique({ where: { id: surveyId }, select: surveySelect }),
    prisma.response.findMany({
      where: { id: { in: responseIds }, surveyId, finished: false },
      select: responseSelect,
    }),
  ]);
  if (!survey) return false;
  const now = new Date();
  return unfinished.some((response) => isInProgress(survey, response, now));
};
