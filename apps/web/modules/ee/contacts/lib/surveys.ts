import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { andVisibleSurveys } from "@/lib/survey/visibility/predicate";

export interface PublishedLinkSurvey {
  id: string;
  name: string;
  /** The distribution its invites are made on: every link survey's own Survey link (ADR 0116). */
  surveyLinkId: string;
}

/** The link surveys a contact can be invited to: live, with a Survey link that isn't paused. */
export const getPublishedLinkSurveys = reactCache(
  async (
    workspaceId: string,
    /** ENG-3282: the surveys the viewer may make a link for. */
    writableSurveyWhere: Prisma.SurveyWhereInput
  ): Promise<PublishedLinkSurvey[]> => {
    try {
      const surveys = await prisma.survey.findMany({
        where: {
          workspaceId,
          status: "inProgress",
          type: "link",
          archivedAt: null,
          ...andVisibleSurveys(writableSurveyWhere),
        },
        select: {
          id: true,
          name: true,
          distributions: { where: { isSurveyLink: true, status: "active" }, select: { id: true }, take: 1 },
        },
      });

      return surveys.flatMap(({ id, name, distributions: [surveyLink] }) =>
        surveyLink ? [{ id, name, surveyLinkId: surveyLink.id }] : []
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);
