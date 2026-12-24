import { cache as reactCache } from "react";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId, ZString } from "@formbricks/types/common";
import { DatabaseError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import { cache } from "@/lib/cache";
import { effectivelyRestrictedWhere } from "@/lib/survey/visibility/predicate";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import {
  type TContactInteractionData,
  hasAnyScopeInteractionFilter,
  tryEvaluateSurveyInteractionSegmentInMemory,
} from "@/modules/ee/contacts/segments/lib/filter/survey-interaction";
import { whereSegmentsOfWorkspace } from "@/modules/ee/contacts/segments/lib/segment-scope";

/**
 * The segments the workspace's surveys can target: the shared ones of its contact directory, whichever
 * workspace made them (decision 24), and its own surveys' private ones. Cached per workspace, so a shared
 * segment edited in another workspace reaches this one's SDK within the TTL, as an edit here does.
 *
 * Only segments some survey uses, of any status, are listed (ENG-1932): the SDK reads a contact's segments
 * only to match a survey's segment, so membership in an unused one is never read. Drafts, paused and
 * completed surveys keep their segments listed, so publishing or resuming one reaches users already in a
 * session, as before. A segment used only as a nested filter is still evaluated: the filter loads it by id.
 */
export const getSegments = reactCache(
  async (workspaceId: string) =>
    await cache.withCache(
      async () => {
        try {
          const directory = await getWorkspaceContactDirectory(workspaceId);
          if (!directory) return [];

          const segments = await prisma.segment.findMany({
            where: { ...whereSegmentsOfWorkspace(workspaceId, directory.id), surveys: { some: {} } },
            select: {
              id: true,
              filters: true,
              directoryId: true,
            },
          });

          return segments || [];
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError) {
            throw new DatabaseError(error.message);
          }

          throw error;
        }
      },
      createCacheKey.workspace.segments(workspaceId),
      60 * 1000 // 1 minutes in milliseconds
    )
);

/** A contact's displays and responses as the contact sync loads them. */
export type TContactInteractionRows = {
  displays: { surveyId: string; createdAt: Date }[];
  responses: { surveyId: string; createdAt: Date; finished: boolean }[];
};

/**
 * The rows the in-memory evaluator reads, each marked with whether it counts for `any` scope (ENG-6870:
 * only workspace-visible surveys do). The restricted surveys among the contact's own are looked up only
 * when `needsAnyScope`, in one query, so a workspace without `any` filters pays nothing on this hot path.
 * In a shared directory the rows include other workspaces' surveys, so the lookup isn't limited to one
 * workspace: a restricted survey anywhere doesn't count, as in the Prisma path.
 */
export const buildContactInteractionData = async (
  rows: TContactInteractionRows,
  needsAnyScope: boolean
): Promise<TContactInteractionData> => {
  const surveyIds = [...new Set([...rows.displays, ...rows.responses].map((row) => row.surveyId))];
  const notCounted =
    needsAnyScope && surveyIds.length > 0
      ? new Set(
          (
            await prisma.survey.findMany({
              where: { id: { in: surveyIds }, AND: [effectivelyRestrictedWhere] },
              select: { id: true },
            })
          ).map((survey) => survey.id)
        )
      : new Set<string>();
  const counts = (surveyId: string) => !notCounted.has(surveyId);
  return {
    displays: rows.displays.map((row) => ({ ...row, countsForAnySurvey: counts(row.surveyId) })),
    responses: rows.responses.map((row) => ({ ...row, countsForAnySurvey: counts(row.surveyId) })),
  };
};

/**
 * The interaction rows marked for in-memory evaluation, or `null` when the `any`-scope lookup fails. Only
 * segments the in-memory path can answer read the rows, and only `any` needs the lookup. On failure the
 * interaction segments fall through to the Prisma path, which applies the same visibility rule itself, so
 * one failed query does not empty every other segment's result.
 */
const loadInteractionData = async (
  workspaceId: string,
  contactId: string,
  rows: TContactInteractionRows,
  segments: ReadonlyArray<{ filters: unknown }>
): Promise<TContactInteractionData | null> => {
  try {
    return await buildContactInteractionData(
      rows,
      segments.some((segment) => hasAnyScopeInteractionFilter((segment.filters ?? []) as TBaseFilters))
    );
  } catch (error) {
    logger.warn(
      { workspaceId, contactId, ...loggableError(error) },
      "Failed to classify interaction rows, evaluating interaction segments through the DB"
    );
    return null;
  }
};

/**
 * In-memory membership, or `null` when this segment needs the Prisma path: it reads more than interactions,
 * there is no interaction data, or evaluation threw. Failures are isolated per segment, like the DB path, so
 * one throw does not wipe out every already-computed segment, and the segment is not silently dropped.
 */
const evaluateInMemory = (
  filters: TBaseFilters,
  interactionData: TContactInteractionData | null,
  now: Date,
  segmentId: string,
  workspaceId: string
): boolean | null => {
  if (!interactionData) return null;
  try {
    return tryEvaluateSurveyInteractionSegmentInMemory(filters, interactionData, now);
  } catch (error) {
    logger.warn(
      { segmentId, workspaceId, ...loggableError(error) },
      "Failed to evaluate segment in memory, falling back to DB query"
    );
    return null;
  }
};

/**
 * The workspace's segments in the contact's directory, which the caller read once. The segment list is
 * cached for a minute and the workspace may have changed directory since, so segments of any other
 * directory are dropped: the contact can't be in them, not even in one without filters.
 */
const getSegmentsOfContactDirectory = async (workspaceId: string, directoryId: string) => {
  const cachedSegments = await getSegments(workspaceId);
  return Array.isArray(cachedSegments)
    ? cachedSegments.filter((segment) => segment.directoryId === directoryId)
    : [];
};

/**
 * The ids of the workspace's segments the contact belongs to. A failed segment or membership query throws
 * (ENG-3725): an empty result would read as "this contact is in no segments" and silently stop every
 * segment-targeted survey until the SDK's next sync, while a failed request answers 500 and reaches Sentry.
 * A segment whose filter segmentFilterToPrismaQuery cannot build is still skipped, whatever the cause.
 */
export const getPersonSegmentIds = async (
  workspaceId: string,
  directoryId: string,
  contactId: string,
  contactUserId: string,
  deviceType: "phone" | "desktop",
  interactionRows: TContactInteractionRows
): Promise<string[]> => {
  try {
    validateInputs([workspaceId, ZId], [directoryId, ZId], [contactId, ZId], [contactUserId, ZString]);

    const segments = await getSegmentsOfContactDirectory(workspaceId, directoryId);
    if (segments.length === 0) return [];

    const interactionData = await loadInteractionData(workspaceId, contactId, interactionRows, segments);

    // A single evaluation instant shared across every segment so all relative windows agree.
    const now = new Date();

    // Phase 1: Classify each segment.
    // - Empty filters → always matches.
    // - Interaction-only segments → evaluated in memory against the contact's already-loaded
    //   displays/responses, avoiding a DB round trip entirely (the hot-path optimization).
    // - Everything else → a Prisma membership check. Build the WHERE clauses sequentially to avoid
    //   connection pool contention: segmentFilterToPrismaQuery can itself hit the DB (e.g.
    //   unmigrated-row checks), so building all concurrently would saturate the pool.
    const alwaysMatchIds: string[] = [];
    const inMemoryMatchIds: string[] = [];
    // All segments here belong to one directory. Only the presence of legacy rows is shared,
    // never the result of comparing a particular value or anything from another identify.
    const identify = { contactId, unmigratedByKey: new Map<string, boolean>() };
    const dbChecks: { segmentId: string; whereClause: Prisma.ContactWhereInput }[] = [];

    for (const segment of segments) {
      const filters = segment.filters as TBaseFilters;

      if (!filters?.length) {
        alwaysMatchIds.push(segment.id);
        continue;
      }

      const inMemoryResult = evaluateInMemory(filters, interactionData, now, segment.id, workspaceId);

      if (inMemoryResult !== null) {
        if (inMemoryResult) {
          inMemoryMatchIds.push(segment.id);
        }
        continue;
      }

      const queryResult = await segmentFilterToPrismaQuery(
        segment.id,
        filters,
        directoryId,
        workspaceId,
        deviceType,
        identify
      );

      if (!queryResult.ok) {
        logger.warn(
          { segmentId: segment.id, workspaceId, error: queryResult.error },
          "Failed to build Prisma query for segment, skipping"
        );
        continue;
      }

      dbChecks.push({ segmentId: segment.id, whereClause: queryResult.data.whereClause });
    }

    if (dbChecks.length === 0) {
      return [...alwaysMatchIds, ...inMemoryMatchIds];
    }

    // Phase 2: Execute the remaining membership checks in a single transaction.
    // Uses one connection instead of N concurrent ones, eliminating pool contention.
    const txResults = await prisma.$transaction(
      dbChecks.map(({ whereClause }) =>
        prisma.contact.findFirst({
          where: { id: contactId, ...whereClause },
          select: { id: true },
        })
      )
    );

    const dbMatchedIds = dbChecks.filter((_, i) => txResults[i] !== null).map(({ segmentId }) => segmentId);

    return [...alwaysMatchIds, ...inMemoryMatchIds, ...dbMatchedIds];
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};
