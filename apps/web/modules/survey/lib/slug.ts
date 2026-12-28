import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TSurveyStatus } from "@formbricks/types/surveys/types";
import { andVisibleSurveys } from "@/lib/survey/visibility/predicate";

export interface TSurveyWithSlug {
  id: string;
  name: string;
  slug: string | null;
  status: TSurveyStatus;
  createdAt: Date;
  workspace: {
    id: string;
    name: string;
    organizationId: string;
  };
}

// Get all surveys with slugs for an organization (for Domain settings page)
export const getSurveysWithSlugsByOrganizationId = reactCache(
  async (
    organizationId: string,
    /** ENG-3282: the viewer's survey-visibility clause, so a restricted survey's slug is not listed. */
    visibleSurveyWhere: Prisma.SurveyWhereInput
  ): Promise<TSurveyWithSlug[]> => {
    try {
      const surveys = await prisma.survey.findMany({
        where: {
          slug: { not: null },
          workspace: { organizationId },
          ...andVisibleSurveys(visibleSurveyWhere),
        },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          createdAt: true,
          workspace: {
            select: { id: true, name: true, organizationId: true },
          },
        },
      });
      return surveys;
    } catch (error) {
      if (isPrismaKnownRequestError(error)) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);
