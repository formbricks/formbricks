import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type { TSurveyType } from "@formbricks/types/surveys/types";
import { DISTRIBUTIONS_PER_SURVEY_MAX } from "./limits";

/**
 * Files a response made through the management API under its survey's Survey link (ADR 0113), as the client
 * API's responses without a distribution are. Empty for an app survey, which has none.
 */
export const connectSurveyLink = async (
  surveyId: string,
  db: Pick<Prisma.TransactionClient, "distribution"> = prisma
): Promise<Pick<Prisma.ResponseCreateInput, "distribution">> => {
  const surveyLink = await db.distribution.findFirst({
    where: { surveyId, isSurveyLink: true, survey: { type: "link" } },
    select: { id: true },
  });
  return surveyLink ? { distribution: { connect: { id: surveyLink.id } } } : {};
};

type TShownDistribution = { id: string; name: string };

/** Selects the distribution a response came through, by its current name. */
export const responseDistributionSelection = { distribution: { select: { id: true, name: true } } } as const;

/**
 * Fills in the Survey link for a link survey's responses that carry no distribution (ADR 0113): those made
 * before distributions, or by a client that sent none. An app survey's responses keep `null`.
 */
export const withSurveyLinkFallback = async <T extends { distribution: TShownDistribution | null }>(
  survey: { id: string; type: TSurveyType },
  responses: T[]
): Promise<T[]> => {
  if (survey.type !== "link" || responses.every((response) => response.distribution)) return responses;
  const surveyLink = await prisma.distribution.findFirst({
    where: { surveyId: survey.id, isSurveyLink: true },
    select: { id: true, name: true },
  });
  return responses.map((response) => ({ ...response, distribution: response.distribution ?? surveyLink }));
};

/**
 * The survey's distributions the Responses filter offers, the Survey link first. Archived ones stay: their
 * responses keep where they came from.
 */
export const getSurveyDistributionOptions = (surveyId: string): Promise<TShownDistribution[]> =>
  prisma.distribution.findMany({
    where: { surveyId },
    select: { id: true, name: true },
    orderBy: [{ isSurveyLink: "desc" }, { createdAt: "asc" }, { id: "asc" }],
    take: DISTRIBUTIONS_PER_SURVEY_MAX,
  });
