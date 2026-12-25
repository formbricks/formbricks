import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { err, ok } from "@formbricks/types/error-handlers";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveySingleUse } from "@formbricks/types/surveys/types";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { loggableError } from "@/lib/utils/loggable-error";
import { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { segmentFiltersReadHiddenSurvey } from "@/modules/ee/contacts/segments/lib/helper";
import { isSegmentOfWorkspace } from "@/modules/ee/contacts/segments/lib/segments";
import { getContactAttributeKeys } from "./contact-attribute-key";
import { getSegment } from "./segment";
import { getSurvey } from "./surveys";

export const getContactsInSegment = reactCache(
  async (
    surveyId: string,
    segmentId: string,
    actor: TSurveyActorContext,
    limit: number,
    skip: number,
    attributeKeys?: string
  ) => {
    try {
      const surveyResult = await getSurvey(surveyId);
      if (!surveyResult.ok) {
        return err(surveyResult.error);
      }

      const survey = surveyResult.data;

      if (survey.type !== "link" || survey.status !== "inProgress") {
        logger.error({ surveyId, segmentId }, "Survey is not a link survey or is not in progress");
        const error: ApiErrorResponseV2 = {
          type: "forbidden",
          details: [{ field: "surveyId", issue: "Invalid survey" }],
        };
        return err(error);
      }

      const segmentResult = await getSegment(segmentId);
      if (!segmentResult.ok) {
        return err(segmentResult.error);
      }

      const segment = segmentResult.data;
      const { directoryId } = segment;
      const filters = segment.filters as TBaseFilters;

      // Every workspace on a contact directory shares its segments (decision 24); the segment's own
      // `workspaceId` is only where it was made.
      if (!directoryId || !(await isSegmentOfWorkspace(segment, survey.workspaceId))) {
        logger.error(
          { surveyId, segmentId },
          "Segment is not in the contact directory of the survey's workspace"
        );
        const error: ApiErrorResponseV2 = {
          type: "bad_request",
          details: [{ field: "segmentId", issue: "Environment mismatch" }],
        };
        return err(error);
      }

      // ENG-6870: the contacts a survey-interaction filter matches are the people who saw, started or
      // completed the surveys it reads, so the caller must be able to read every one of them.
      if (await segmentFiltersReadHiddenSurvey(filters, survey.workspaceId, actor, segment.id)) {
        logger.warn({ surveyId, segmentId }, "Segment filters read surveys the caller cannot access");
        const error: ApiErrorResponseV2 = {
          type: "forbidden",
          details: [{ field: "segmentId", issue: "Segment filters read surveys this API key cannot access" }],
        };
        return err(error);
      }

      const segmentFilterToPrismaQueryResult = await segmentFilterToPrismaQuery(
        segment.id,
        filters,
        directoryId,
        survey.workspaceId
      );

      if (!segmentFilterToPrismaQueryResult.ok) {
        return err(segmentFilterToPrismaQueryResult.error);
      }

      const { whereClause } = segmentFilterToPrismaQueryResult.data;

      const contactAttributeKeysResult = await getContactAttributeKeys(survey.workspaceId);
      if (!contactAttributeKeysResult.ok) {
        return err(contactAttributeKeysResult.error);
      }

      const allAttributeKeys = contactAttributeKeysResult.data;

      const fieldArray = (attributeKeys ?? "").split(",").map((field) => field.trim());
      const attributesToInclude = fieldArray.filter((field) => allAttributeKeys.includes(field));

      const allowedAttributes = attributesToInclude.slice(0, 20);

      const [totalContacts, contacts] = await prisma.$transaction([
        prisma.contact.count({
          where: whereClause,
        }),

        prisma.contact.findMany({
          where: whereClause,
          select: {
            id: true,
            attributes: {
              where: {
                attributeKey: {
                  key: {
                    in: allowedAttributes,
                  },
                },
              },
              select: {
                attributeKey: {
                  select: {
                    key: true,
                  },
                },
                value: true,
              },
            },
          },
          take: limit,
          skip: skip,
          orderBy: {
            createdAt: "desc",
          },
        }),
      ]);

      const contactsWithAttributes = contacts.map((contact) => {
        const attributes = contact.attributes.reduce(
          (acc, attr) => {
            acc[attr.attributeKey.key] = attr.value;
            return acc;
          },
          {} as Record<string, string>
        );
        return {
          contactId: contact.id,
          ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
        };
      });

      return ok({
        // The route builds each contact's link from this, so the survey is read once per request.
        survey: { id: survey.id, singleUse: survey.singleUse as TSurveySingleUse },
        data: contactsWithAttributes,
        meta: {
          total: totalContacts,
          limit: limit,
          offset: skip,
        },
      });
    } catch (error) {
      logger.error({ ...loggableError(error), surveyId, segmentId }, "Error getting contacts in segment");
      const apiError: ApiErrorResponseV2 = {
        type: "internal_server_error",
      };
      return err(apiError);
    }
  }
);
