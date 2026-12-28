import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { ZId, ZOptionalNumber, ZString } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TResponse,
  TResponseContact,
  TResponseFilterCriteria,
  TResponseWithQuotas,
  ZResponseFilterCriteria,
} from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { type TCreatedAtKeyset, ZCreatedAtKeyset, createdAtKeysetArgs } from "@/lib/utils/created-at-keyset";
import {
  responseDistributionSelection,
  withSurveyLinkFallback,
} from "@/modules/distributions/lib/response-distribution";
import {
  getWorkspaceContactDirectoryId,
  whereContactsOfWorkspace,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getSurvey } from "../survey/service";
import { validateInputs } from "../utils/validate";
import { getSurveyFilteringValues } from "./filtering-values";
import { TResponseCursor, ZResponseCursor, whereAfterResponseCursor } from "./pagination";
import { getResponseContact, mapResponsePrismaToResponse, responseSelection } from "./response-selection";
import { toResultsResponseContact } from "./results-contact";
import { buildWhereClause } from "./where-clause";

const RESPONSES_PER_PAGE = 10;

/**
 * Scoped by workspace on purpose: this feeds the contact detail page, which is reached through a
 * workspace id in the URL. A contact id alone is not a tenant boundary, so the contact must be in the
 * workspace's contact directory. A shared directory shares its contacts, not their responses: only
 * responses to this workspace's surveys are listed.
 */
/**
 * The responses of a contact that a viewer of the workspace may see: the contact must be in the
 * workspace's directory (ENG-2290), and the response's survey must belong to the workspace and pass the
 * viewer's survey-visibility clause (ENG-3282). The contact list and its count share it, so they can't drift.
 */
const whereResponsesOfContact = (
  contactId: string,
  workspaceId: string,
  visibleSurveyWhere: Prisma.SurveyWhereInput
): Prisma.ResponseWhereInput => ({
  contactId,
  contact: whereContactsOfWorkspace(workspaceId),
  survey:
    Object.keys(visibleSurveyWhere).length > 0
      ? { AND: [{ workspaceId }, visibleSurveyWhere] }
      : { workspaceId },
});

export const getResponsesByContactId = reactCache(
  async (
    contactId: string,
    workspaceId: string,
    /** ENG-3282: the viewer's survey-visibility clause, applied to each response's survey. */
    visibleSurveyWhere: Prisma.SurveyWhereInput,
    /** ENG-7962: one page of the contact's activity timeline, never every response. */
    keyset: TCreatedAtKeyset
  ): Promise<TResponseWithQuotas[]> => {
    validateInputs([contactId, ZId], [workspaceId, ZId], [keyset, ZCreatedAtKeyset]);
    const page = createdAtKeysetArgs(keyset);
    const scope = whereResponsesOfContact(contactId, workspaceId, visibleSurveyWhere);

    try {
      const responsePrisma = await prisma.response.findMany({
        where: page.where ? { AND: [scope, page.where] } : scope,
        select: {
          ...responseSelection,
          // The contact page's response cards mark what the respondent was not shown (ENG-6936).
          notShown: true,
          // ...and show the survey invite each response came from (ADR 0079).
          inviteId: true,
          quotaLinks: {
            where: {
              status: "screenedIn",
            },
            include: {
              quota: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
        take: page.take,
        orderBy: page.orderBy,
      });

      const responses: TResponseWithQuotas[] = [];

      for (const response of responsePrisma) {
        const responseContact: TResponseContact = {
          id: response.contact?.id as string,
          userId: response.contact?.attributes.find((attribute) => attribute.attributeKey.key === "userId")
            ?.value,
        };

        responses.push({
          ...response,
          contact: responseContact,

          tags: response.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
          quotas: response.quotaLinks.map((quotaLinkPrisma) => quotaLinkPrisma.quota),
        });
      }

      return responses;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getResponseBySingleUseId = reactCache(
  async (surveyId: string, singleUseId: string): Promise<TResponse | null> => {
    validateInputs([surveyId, ZId], [singleUseId, ZString]);

    try {
      const responsePrisma = await prisma.response.findUnique({
        where: {
          surveyId_singleUseId: { surveyId, singleUseId },
        },
        select: responseSelection,
      });

      if (!responsePrisma) {
        return null;
      }

      return mapResponsePrismaToResponse(responsePrisma);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

/**
 * One response as v1 serves it. `withInviteId` also reads the survey invite it came from (ADR 0079), for
 * Workflows, which read it as `response.inviteId`; v1 itself never asks, so its payload stays as it was.
 */
export const getResponse = reactCache(
  async (
    responseId: string,
    options?: { withInviteId?: boolean }
  ): Promise<(TResponse & Pick<TResponseWithQuotas, "inviteId">) | null> => {
    validateInputs([responseId, ZId]);

    try {
      const responsePrisma = await prisma.response.findUnique({
        where: {
          id: responseId,
        },
        select: { ...responseSelection, ...(options?.withInviteId && { inviteId: true }) },
      });

      if (!responsePrisma) {
        return null;
      }

      return mapResponsePrismaToResponse(responsePrisma);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getResponseWithQuotas = reactCache(
  async (responseId: string): Promise<TResponseWithQuotas | null> => {
    validateInputs([responseId, ZId]);

    try {
      const responsePrisma = await prisma.response.findUnique({
        where: {
          id: responseId,
        },
        select: {
          ...responseSelection,
          // The response card reads it to mark what the respondent was not shown (ENG-6936).
          notShown: true,
          // ...the survey invite it came from (ADR 0079), the distribution it came through...
          inviteId: true,
          ...responseDistributionSelection,
          // ...and whether the survey's workspace still reaches the contact.
          contact: { select: { ...responseSelection.contact.select, directoryId: true } },
          survey: { select: { workspaceId: true, type: true } },
          quotaLinks: {
            where: { status: "screenedIn" },
            include: { quota: { select: { id: true, name: true } } },
          },
        },
      });

      if (!responsePrisma) {
        return null;
      }

      const { quotaLinks, survey, ...rest } = responsePrisma;
      const [workspaceDirectoryId, [{ distribution }]] = await Promise.all([
        rest.contact ? getWorkspaceContactDirectoryId(survey.workspaceId) : null,
        withSurveyLinkFallback({ id: rest.surveyId, type: survey.type }, [rest]),
      ]);
      return {
        ...mapResponsePrismaToResponse(rest),
        contact: toResultsResponseContact(rest.contact, workspaceDirectoryId),
        quotas: quotaLinks.map((ql) => ql.quota),
        distribution,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getResponseSnapshotForPipeline = async (responseId: string): Promise<TResponse | null> => {
  validateInputs([responseId, ZId]);

  try {
    const responsePrisma = await prisma.response.findUnique({
      where: {
        id: responseId,
      },
      select: responseSelection,
    });

    if (!responsePrisma) {
      return null;
    }

    return mapResponsePrismaToResponse(responsePrisma);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const getResponseFilteringValues = reactCache(async (surveyId: string) => {
  validateInputs([surveyId, ZId]);

  try {
    const survey = await getSurvey(surveyId);
    if (!survey) {
      throw new ResourceNotFoundError("Survey", surveyId);
    }

    // Distinct-value queries scoped to the survey just loaded, not a read of every response;
    // no cache, see `getSurveyFilteringValues` for the freshness and cost trade-off (ENG-3755).
    return await getSurveyFilteringValues(survey);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

export const getResponses = reactCache(
  async (
    surveyId: string,
    limit?: number,
    offset?: number,
    filterCriteria?: TResponseFilterCriteria,
    cursor?: TResponseCursor,
    // The not-shown record (ENG-6936) is read only for the app's own results, never for the v1 management
    // API or the standard export, which also read through here. Whether the workspace still reaches each
    // contact is read for the app's results and the standard export, not for the v1 management API, and
    // so is the survey invite each response came from (ADR 0079).
    options?: {
      withNotShown?: boolean;
      withContactAvailability?: boolean;
      withInviteId?: boolean;
      /** The distribution each response came through, for the app's own results (ENG-8347). */
      withDistribution?: boolean;
      /** A condition ANDed with the filter: the standard export's fixed set of responses. */
      within?: Prisma.ResponseWhereInput;
      /**
       * The survey, already read by the caller: the standard export passes the one it opened with, so a
       * batch costs its response read alone rather than another read of the survey (ENG-3802).
       */
      survey?: TSurvey;
    }
  ): Promise<TResponseWithQuotas[]> => {
    validateInputs(
      [surveyId, ZId],
      [limit, ZOptionalNumber],
      [offset, ZOptionalNumber],
      [filterCriteria, ZResponseFilterCriteria.optional()],
      [cursor, ZResponseCursor.optional()]
    );

    limit = limit ?? RESPONSES_PER_PAGE;
    if (options?.survey && options.survey.id !== surveyId) {
      // A caller bug, not bad input: a plain Error, so no handler maps it to a 4xx.
      throw new Error("getResponses: the survey passed in is not the one whose responses are read");
    }
    const survey = options?.survey ?? (await getSurvey(surveyId));
    if (!survey) return [];
    try {
      const filtered: Prisma.ResponseWhereInput = {
        surveyId,
        ...buildWhereClause(survey, filterCriteria),
      };
      const whereClause: Prisma.ResponseWhereInput = options?.within
        ? { AND: [filtered, options.within] }
        : filtered;

      const responses = await prisma.response.findMany({
        where: whereAfterResponseCursor(whereClause, cursor),
        select: {
          ...responseSelection,
          ...(options?.withNotShown && { notShown: true }),
          ...(options?.withInviteId && { inviteId: true }),
          ...(options?.withDistribution && responseDistributionSelection),
          contact: { select: { ...responseSelection.contact.select, directoryId: true } },
          quotaLinks: {
            where: {
              status: "screenedIn",
            },
            include: {
              quota: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
        orderBy: [
          {
            createdAt: "desc",
          },
          {
            id: "desc", // Secondary sort by ID for consistent pagination
          },
        ],
        take: limit,
        skip: offset,
      });

      // Read only when a response has a contact: an anonymous page needs no directory.
      const workspaceDirectoryId =
        options?.withContactAvailability && responses.some((response) => response.contact)
          ? await getWorkspaceContactDirectoryId(survey.workspaceId)
          : null;

      const transformedResponses: TResponseWithQuotas[] = responses.map((responsePrisma) => {
        const { quotaLinks, ...response } = responsePrisma;
        return {
          ...response,
          contact: options?.withContactAvailability
            ? toResultsResponseContact(responsePrisma.contact, workspaceDirectoryId)
            : getResponseContact(responsePrisma),
          tags: responsePrisma.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
          quotas: quotaLinks.map((quotaLinkPrisma) => quotaLinkPrisma.quota),
        };
      });

      return options?.withDistribution
        ? await withSurveyLinkFallback(
            survey,
            transformedResponses.map((response) => ({
              ...response,
              distribution: response.distribution ?? null,
            }))
          )
        : transformedResponses;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getResponsesByWorkspaceId = reactCache(
  async (workspaceId: string, limit?: number, offset?: number): Promise<TResponse[]> => {
    validateInputs([workspaceId, ZId], [limit, ZOptionalNumber], [offset, ZOptionalNumber]);

    try {
      const responses = await prisma.response.findMany({
        where: {
          survey: {
            workspaceId,
          },
        },
        select: responseSelection,
        orderBy: [
          {
            createdAt: "desc",
          },
        ],
        take: limit,
        skip: offset,
      });

      const transformedResponses: TResponse[] = responses.map((responsePrisma) => ({
        ...responsePrisma,
        contact: getResponseContact(responsePrisma),
        tags: responsePrisma.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
      }));

      return transformedResponses;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

export const getResponseCountBySurveyId = reactCache(
  async (surveyId: string, filterCriteria?: TResponseFilterCriteria): Promise<number> => {
    validateInputs([surveyId, ZId], [filterCriteria, ZResponseFilterCriteria.optional()]);

    try {
      const survey = await getSurvey(surveyId);
      if (!survey) return 0;

      const responseCount = await prisma.response.count({
        where: {
          surveyId: surveyId,
          ...buildWhereClause(survey, filterCriteria),
        },
      });
      return responseCount;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

/** The number of responses `getResponsesByContactId` lists, counted without loading them (ENG-7963). */
export const getResponseCountByContactId = reactCache(
  async (
    contactId: string,
    workspaceId: string,
    /** ENG-3282: the viewer's survey-visibility clause, applied to each response's survey. */
    visibleSurveyWhere: Prisma.SurveyWhereInput
  ): Promise<number> => {
    validateInputs([contactId, ZId], [workspaceId, ZId]);

    try {
      return await prisma.response.count({
        where: whereResponsesOfContact(contactId, workspaceId, visibleSurveyWhere),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);
