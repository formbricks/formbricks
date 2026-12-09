import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";

const toDatabaseError = (error: unknown): unknown =>
  error instanceof Prisma.PrismaClientKnownRequestError ? new DatabaseError(error.message) : error;

const countResponses = async (where: Prisma.ResponseWhereInput): Promise<number> => {
  try {
    return await prisma.response.count({ where });
  } catch (error) {
    throw toDatabaseError(error);
  }
};

/**
 * Both counts the survey editor shows, read in one grouped query instead of two `COUNT`s:
 * every response row including partial starts, and the completed ones only.
 */
export const getResponseCountsBySurveyId = reactCache(
  async (surveyId: string): Promise<{ responseCount: number; finishedResponseCount: number }> => {
    try {
      const groups = await prisma.response.groupBy({
        by: ["finished"],
        where: { surveyId },
        _count: { _all: true },
      });

      return groups.reduce(
        (counts, group) => ({
          responseCount: counts.responseCount + group._count._all,
          finishedResponseCount: counts.finishedResponseCount + (group.finished ? group._count._all : 0),
        }),
        { responseCount: 0, finishedResponseCount: 0 }
      );
    } catch (error) {
      throw toDatabaseError(error);
    }
  }
);

/** Counts every response row for the survey, including partial starts. */
export const getResponseCountBySurveyId = reactCache(
  async (surveyId: string): Promise<number> => countResponses({ surveyId })
);

/**
 * Counts completed responses only. The response limit ("Close survey on response limit") is
 * defined in terms of completed responses, so partial starts must never count towards it —
 * anything comparing against `survey.autoComplete` has to use this count.
 */
export const getFinishedResponseCountBySurveyId = reactCache(
  async (surveyId: string): Promise<number> => countResponses({ surveyId, finished: true })
);
