import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import type { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurveyStatus, TSurveyType } from "@formbricks/types/surveys/types";
import { andVisibleSurveys } from "@/lib/survey/visibility/predicate";

export interface TSurveyBySlug {
  id: string;
  workspaceId: string;
  type: TSurveyType;
  status: TSurveyStatus;
  archivedAt: Date | null;
}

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

// Find a survey by its slug
export const getSurveyBySlug = reactCache(async (slug: string): Promise<TSurveyBySlug | null> => {
  try {
    const survey = await prisma.survey.findUnique({
      where: { slug },
      select: { id: true, workspaceId: true, type: true, status: true, archivedAt: true },
    });
    return survey;
  } catch (error) {
    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
});

// Update a survey's slug
export const updateSurveySlug = async (
  surveyId: string,
  slug: string | null
): Promise<{ id: string; slug: string | null; updatedAt: Date }> => {
  try {
    const result = await prisma.survey.update({
      where: { id: surveyId },
      data: { slug },
      select: { id: true, slug: true, updatedAt: true },
    });
    return result;
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new InvalidInputError("A survey with this slug already exists");
    }

    if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    if (isPrismaKnownRequestError(error)) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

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
