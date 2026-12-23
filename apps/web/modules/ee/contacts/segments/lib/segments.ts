import { isDeepStrictEqual } from "node:util";
import { cache as reactCache } from "react";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError, isUniqueConstraintError } from "@formbricks/database/errors";
import { Prisma, type SegmentWhereInput, type SegmentWhereUniqueInput } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ZId, ZString } from "@formbricks/types/common";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import {
  TBaseFilters,
  TSegment,
  TSegmentCreateInput,
  TSegmentUpdateInput,
  TSegmentWithSurveyRefs,
  ZSegmentCreateInput,
  ZSegmentFilters,
  ZSegmentUpdateInput,
} from "@formbricks/types/segment";
import { getSurvey } from "@/lib/survey/service";
import { andVisibleSurveys } from "@/lib/survey/visibility/predicate";
import { escapeLikePattern } from "@/lib/utils/like-pattern";
import { validateInputs } from "@/lib/utils/validate";
import {
  ContactDirectoryMissingError,
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE,
  searchForAttributeKeyInSegment,
} from "@/modules/ee/contacts/segments/lib/utils";
import { holdSegmentFilterAttributeKeys } from "./attribute-key-use";
import { collectSegmentFilterSurveyIds, redactSegmentFilterSurveyIds } from "./filter-survey-ids";
import {
  PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE,
  PRIVATE_SEGMENT_SHARED_WITH_OTHER_SURVEYS_MESSAGE,
  SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE,
  SegmentSurveysChangedError,
} from "./segment-errors";
import {
  type TSegmentWorkspaceScope,
  isSegmentVisibleToWorkspace,
  privateSegmentKey,
  whereSegmentsOfDirectoryOrWorkspace,
  whereSegmentsOfWorkspace,
  whereWorkspaceInScope,
  workspaceIdsOfScope,
} from "./segment-scope";
import {
  assertPrivateSegmentKeepsTitle,
  assertTitleIsNotSurveyId,
  needsSurveyIdTitleCheck,
  throwSegmentTitleTaken,
} from "./segment-titles";

export const selectSegment = {
  id: true,
  createdAt: true,
  updatedAt: true,
  title: true,
  description: true,
  workspaceId: true,
  directoryId: true,
  filters: true,
  isPrivate: true,
  surveys: {
    select: {
      id: true,
      name: true,
      status: true,
    },
  },
} satisfies Prisma.SegmentSelect;

export type PrismaSegment = Prisma.SegmentGetPayload<{ select: typeof selectSegment }>;

/**
 * `selectSegment` for a read whose segments list the surveys of `workspaceIds` only, through the viewer's
 * visibility clause: one workspace for the survey editor, or the linked workspaces the caller can read for
 * a read through a contact directory (ADR 0096). A shared segment can target surveys of every workspace on
 * its directory (decision 24); the names and ids of the other workspaces' surveys never leave the server.
 */
export const selectSegmentForWorkspaces = (
  workspaceIds: readonly string[],
  visibleSurveyWhere: Prisma.SurveyWhereInput
) =>
  ({
    ...selectSegment,
    surveys: {
      ...selectSegment.surveys,
      where: { workspaceId: { in: [...workspaceIds] }, ...andVisibleSurveys(visibleSurveyWhere) },
    },
  }) satisfies Prisma.SegmentSelect;

/**
 * A segment as the service reads it, with the contact directory it belongs to. Every scope check compares
 * that directory (decision 24): `workspaceId` is only the workspace the segment was created in.
 */
export type TSegmentWithDirectory = TSegmentWithSurveyRefs & { directoryId: string | null };

export const transformPrismaSegment = (segment: PrismaSegment): TSegmentWithDirectory => {
  const activeSurveys = segment.surveys
    .filter((survey) => survey.status === "inProgress")
    .map((survey) => ({ id: survey.id, name: survey.name }));

  const inactiveSurveys = segment.surveys
    .filter((survey) => survey.status !== "inProgress")
    .map((survey) => ({ id: survey.id, name: survey.name }));

  return {
    ...segment,
    surveys: segment.surveys.map((survey) => survey.id),
    activeSurveys,
    inactiveSurveys,
  };
};

export const getSegment = reactCache(async (segmentId: string): Promise<TSegmentWithDirectory> => {
  validateInputs([segmentId, ZId]);
  try {
    const segment = await prisma.segment.findUnique({
      where: {
        id: segmentId,
      },
      select: selectSegment,
    });

    if (!segment) {
      throw new ResourceNotFoundError("segment", segmentId);
    }

    return transformPrismaSegment(segment);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});

/**
 * The filters of several segments in one read, for the recursion check: a level of references costs one
 * query instead of one per segment. Scoped to the segments the workspace reaches, like every other
 * nested-segment read: its directory's shared segments and its own private ones (decision 24), or its own
 * segments while it has no directory (decision 3). A tree naming a segment outside that is refused rather
 * than followed. Only ids that exist come back; the caller reports a missing one, so it names the id its
 * walk met.
 */
export const getSegmentsByIds = async (
  segmentIds: string[],
  workspaceId: string,
  client: Prisma.TransactionClient = prisma
): Promise<{ id: string; filters: TBaseFilters }[]> => {
  validateInputs([segmentIds, z.array(ZId)], [workspaceId, ZId]);
  try {
    const directory = await getWorkspaceContactDirectory(workspaceId);
    const segments = await client.segment.findMany({
      where: {
        id: { in: segmentIds },
        // Without a directory, only the workspace's own directoryless segments: the rows it left in a
        // former directory keep its id but are that directory's.
        ...(directory
          ? whereSegmentsOfWorkspace(workspaceId, directory.id)
          : { workspaceId, directoryId: null }),
      },
      select: { id: true, filters: true },
    });
    return segments.map((segment) => ({ id: segment.id, filters: segment.filters as TBaseFilters }));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * ENG-7756: whether any of `segmentIds` is a private segment that shares, or can come to share, a contact
 * directory with the segment a write puts in `directoryId`, whichever workspace's survey it targets.
 * `directoryId` is the directory the write lands in, the one the caller's guard is given (`null`: the
 * segment stays in a workspace with no directory), so the answer covers exactly what that segment reaches
 * once stored. A workspace joining a directory brings its directoryless segments with their ids
 * (`adoptDirectorylessRows`, as the one-time directory backfill did), and nothing moves a segment from one
 * directory to another, so that is:
 * - a private segment of the write's directory;
 * - a directoryless one of a workspace of the same organization (either workspace may join the other's
 *   directory, or both the same one);
 * - while the write keeps the segment in a workspace with no directory, a private segment of any of its
 *   organization's directories (the workspace may join one, bringing the nesting segment).
 * A private segment of another directory, or of another organization, is accepted as any unknown id is:
 * survey copy carries such references across directories. Unlike `getSegmentsByIds`, not scoped to what
 * the workspace sees: another workspace's private segment is one survey's targeting all the same. One
 * query, on `client`, that answers yes or no, so nothing of a segment the workspace can't see leaves it.
 */
export const hasReachablePrivateSegment = async (
  segmentIds: string[],
  workspaceId: string,
  directoryId: string | null,
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  validateInputs([segmentIds, z.array(ZId)], [workspaceId, ZId]);
  try {
    const privateSegment = await client.segment.findFirst({
      where: {
        id: { in: segmentIds },
        isPrivate: true,
        OR: [
          directoryId
            ? { directoryId }
            : { directory: { organization: { workspaces: { some: { id: workspaceId } } } } },
          { directoryId: null, workspace: { organization: { workspaces: { some: { id: workspaceId } } } } },
        ],
      },
      select: { id: true },
    });
    return privateSegment !== null;
  } catch (error) {
    return rethrowAsDatabaseError(error);
  }
};

/**
 * `getSegments`' survey-reference scope for the server-side callers that need every survey of the workspace
 * a segment is attached to, visible to the viewer or not — reference validation and copy naming, whose
 * results never reach a browser. A shared constant, not an inline `{}`, so `reactCache` keeps its dedupe and every
 * unscoped caller is greppable.
 */
export const ALL_SEGMENT_SURVEY_REFS: Prisma.SurveyWhereInput = Object.freeze({});

/**
 * ENG-7556: a private segment is its survey's targeting, so it is the viewer's to read only when they see
 * every survey it is attached to, and at least one: an orphan has no survey to vouch for it. Fails closed,
 * like `isPrivateSegmentOfHiddenSurvey`, its twin for a segment already read.
 */
const privateSegmentOfVisibleSurveys = (visibleSurveyWhere: Prisma.SurveyWhereInput): SegmentWhereInput => ({
  isPrivate: true,
  AND: [{ surveys: { some: {} } }, { surveys: { every: visibleSurveyWhere } }],
});

/**
 * Each segment's `surveys` / `activeSurveys` / `inactiveSurveys` are the surveys of `surveyWorkspaceIds`
 * only, the workspace's own by default (`selectSegmentForWorkspaces`).
 * @param visibleSurveyWhere ENG-3282: the `Survey` clause each segment's `activeSurveys` /
 *   `inactiveSurveys` are read through. Required, so no page can forget it and ship restricted survey
 *   names and ids to the browser: pass `getUserVisibleSurveyWhere(...)` for anything a viewer sees, and
 *   `ALL_SEGMENT_SURVEY_REFS` only where the result stays on the server. ENG-7556: it also scopes the
 *   private segments, which are their surveys' targeting (`privateSegmentOfVisibleSurveys`).
 */
export const getSegments = reactCache(
  async (
    workspaceId: string,
    visibleSurveyWhere: Prisma.SurveyWhereInput,
    /**
     * The workspaces whose surveys each segment lists; the workspace alone by default. The Segments page
     * passes every linked workspace the viewer can read, the scope its table reads from the directory.
     */
    surveyWorkspaceIds: readonly string[] = [workspaceId]
  ): Promise<TSegmentWithDirectory[]> => {
    validateInputs([workspaceId, ZId], [surveyWorkspaceIds, z.array(ZId)]);
    const isScoped = Object.keys(visibleSurveyWhere).length > 0;
    try {
      const directory = await getWorkspaceContactDirectory(workspaceId);
      if (!directory) return [];

      const segments = await prisma.segment.findMany({
        where: isScoped
          ? {
              AND: [
                whereSegmentsOfWorkspace(workspaceId, directory.id),
                { OR: [{ isPrivate: false }, privateSegmentOfVisibleSurveys(visibleSurveyWhere)] },
              ],
            }
          : whereSegmentsOfWorkspace(workspaceId, directory.id),
        select: selectSegmentForWorkspaces(surveyWorkspaceIds, visibleSurveyWhere),
      });

      if (!segments) {
        return [];
      }

      // ENG-7539: the filters reach the browser as well, so they name only surveys this viewer sees.
      return await redactSegmentsForViewer(
        segments.map((segment) => transformPrismaSegment(segment)),
        { workspaceId, directoryId: directory.id, visibleSurveyWhere }
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

/**
 * ENG-7539: which of `surveyIds` (the ids segment filters name) stay in what a viewer reads, in one query.
 * The same set a write puts back the rest from (`restoreHiddenSegmentSurveyIds`), so a tree sent back
 * unchanged loses nothing:
 * - surveys of `workspaceIds` (the workspaces whose surveys the read shows by visibility) that
 *   `visibleSurveyWhere` admits (ENG-3282);
 * - a survey of another workspace on `directoryId` that `visibleSurveyWhere` admits. A shared segment can
 *   name those (decision 24), and the editor shows each as "Survey in another workspace" by id only, so
 *   removing one there sticks. A Restricted survey there the viewer can't see is hidden.
 * Everything else (a hidden survey of the scope, another directory's survey, an id that names nothing)
 * is hidden.
 */
export const getVisibleFilterSurveyIds = async (
  surveyIds: readonly string[],
  {
    workspaceIds,
    directoryId,
    visibleSurveyWhere,
  }: {
    workspaceIds: readonly string[];
    /** Their contact directory; `null` when there is none, so no other workspace's survey stays. */
    directoryId: string | null;
    visibleSurveyWhere: Prisma.SurveyWhereInput;
  }
): Promise<Set<string>> => {
  // A draft may have stored a value that is not an id: it names no survey anywhere.
  const ids = [...new Set(surveyIds)].filter((surveyId) => ZId.safeParse(surveyId).success);
  if (ids.length === 0) return new Set();
  const scope = [...workspaceIds];
  const surveys = await prisma.survey.findMany({
    where: {
      id: { in: ids },
      OR: [
        { AND: [{ workspaceId: { in: scope } }, visibleSurveyWhere] },
        // A survey of a sibling workspace stays only if the viewer may see it: a Restricted one there
        // is hidden like one of the scope.
        ...(directoryId
          ? [
              {
                AND: [
                  { workspaceId: { notIn: scope }, workspace: { contactDirectoryId: directoryId } },
                  visibleSurveyWhere,
                ],
              },
            ]
          : []),
      ],
    },
    select: { id: true },
  });
  return new Set(surveys.map((survey) => survey.id));
};

/**
 * ENG-7539: `segments` as a viewer of `workspaceId` receives them: the survey ids their survey-interaction
 * filters name that the viewer may not see are taken out, and each filter that lost some says how many
 * (`hiddenSurveyCount`), so the app shows it as a locked rule. For every segment that reaches a browser:
 * the stored trees keep those ids, and the app's writes put them back (`restoreHiddenSegmentSurveyIds`).
 * One query over all the ids, and none when `visibleSurveyWhere` hides nothing (`ALL_SEGMENT_SURVEY_REFS`,
 * an organization owner or manager), as the writes then restore nothing either.
 */
export const redactSegmentsForViewer = async <T extends Pick<TSegment, "filters">>(
  segments: T[],
  {
    workspaceId,
    directoryId,
    visibleSurveyWhere,
  }: {
    workspaceId: string;
    /** The workspace's contact directory, when the caller already read it. */
    directoryId?: string | null;
    visibleSurveyWhere: Prisma.SurveyWhereInput;
  }
): Promise<T[]> => {
  if (Object.keys(visibleSurveyWhere).length === 0) return segments;
  const surveyIds = segments.flatMap((segment) => collectSegmentFilterSurveyIds(segment.filters));
  if (surveyIds.length === 0) return segments;

  const visibleSurveyIds = await getVisibleFilterSurveyIds(surveyIds, {
    workspaceIds: [workspaceId],
    directoryId:
      directoryId === undefined
        ? ((await getWorkspaceContactDirectory(workspaceId))?.id ?? null)
        : directoryId,
    visibleSurveyWhere,
  });
  return segments.map((segment) => ({
    ...segment,
    filters: redactSegmentFilterSurveyIds(segment.filters, visibleSurveyIds, { countHidden: true }),
  }));
};

/** `redactSegmentsForViewer` for the segment a survey is targeted with, as the survey reaches a browser. */
export const redactSurveySegmentForViewer = async <T extends { segment: TSegment | null }>(
  survey: T,
  viewer: { workspaceId: string; visibleSurveyWhere: Prisma.SurveyWhereInput }
): Promise<T> => {
  if (!survey.segment) return survey;
  const [segment] = await redactSegmentsForViewer([survey.segment], viewer);
  return { ...survey, segment };
};

/**
 * ENG-7539: which of `surveyIds` are Restricted surveys (`visibility = restricted`) a segment of `scope`
 * can name: surveys of its workspaces, or of any workspace on its contact directory (decision 24). One
 * query; ids that are not ids name nothing. Scoped so a refusal never tells whether a survey elsewhere on
 * the instance is Restricted: a foreign id gets the same answer whatever it names.
 */
export const getRestrictedSurveyIds = async (
  surveyIds: readonly string[],
  scope: { workspaceIds: readonly string[]; directoryId: string | null }
): Promise<string[]> => {
  const ids = [...new Set(surveyIds)].filter((surveyId) => ZId.safeParse(surveyId).success);
  if (ids.length === 0) return [];
  const surveys = await prisma.survey.findMany({
    where: {
      id: { in: ids },
      visibility: "restricted",
      OR: [
        { workspaceId: { in: [...scope.workspaceIds] } },
        ...(scope.directoryId ? [{ workspace: { contactDirectoryId: scope.directoryId } }] : []),
      ],
    },
    select: { id: true },
  });
  return surveys.map((survey) => survey.id);
};

export interface TSurveyFilterRef {
  id: string;
  name: string;
  status: string;
  /** ENG-7539: a Restricted survey can't be newly named in a segment filter. */
  visibility: "restricted" | "workspace";
}

/**
 * Upper bound on surveys returned for the picker. Keeps the query and client payload from growing
 * unboundedly with the workspace's survey count; the picker searches client-side over this set. A
 * workspace exceeding this many surveys would need server-side search (tracked as a follow-up), which
 * is far beyond any realistic count today.
 */
export const SURVEY_FILTER_REF_LIMIT = 1000;

/**
 * Minimal survey list for the segment survey-interaction filter picker: id + name + status,
 * scoped to the workspace. Survey has a direct workspaceId column so no environment/project join
 * is needed. Bounded by {@link SURVEY_FILTER_REF_LIMIT}, most-recently-updated first.
 */
export const getSurveyRefsForWorkspace = reactCache(
  async (
    workspaceId: string,
    /** ENG-3282: the viewer's survey-visibility clause. */
    visibleSurveyWhere: Prisma.SurveyWhereInput
  ): Promise<TSurveyFilterRef[]> => {
    validateInputs([workspaceId, ZId]);
    try {
      return await prisma.survey.findMany({
        where: { workspaceId, ...andVisibleSurveys(visibleSurveyWhere) },
        select: { id: true, name: true, status: true, visibility: true },
        orderBy: { updatedAt: "desc" },
        take: SURVEY_FILTER_REF_LIMIT,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/**
 * Returns the subset of `surveyIds` that actually belong to `workspaceScope` (one workspace, or several of
 * one directory, see `TSegmentWorkspaceScope`). Unlike
 * {@link getSurveyRefsForWorkspace} (which caps at {@link SURVEY_FILTER_REF_LIMIT} for the picker),
 * this queries by the exact ids being validated, so it stays correct for workspaces with more than
 * that many surveys — a referenced-but-valid survey outside the picker's recent window is no longer
 * wrongly rejected. Ids are deduplicated and looked up in bounded sequential batches (ENG-2305),
 * mirroring {@link getSurveyWorkspaceIdMap}. Returns an empty set for an empty input without
 * hitting the DB.
 *
 * @param visibleSurveyWhere ENG-3282: the caller's survey-visibility clause. Required, like
 *   {@link getSegments}', so a survey reference is never validated against surveys the caller cannot see
 *   by omission: a hidden id must answer exactly like an unknown one.
 */
export const getExistingWorkspaceSurveyIds = reactCache(
  async (
    workspaceScope: TSegmentWorkspaceScope,
    surveyIds: string[],
    visibleSurveyWhere: Prisma.SurveyWhereInput,
    client: Prisma.TransactionClient = prisma
  ): Promise<Set<string>> => {
    validateInputs([workspaceIdsOfScope(workspaceScope), z.array(ZId)], [surveyIds, z.array(ZId)]);
    const workspaceId = whereWorkspaceInScope(workspaceScope);
    const uniqueSurveyIds = Array.from(new Set(surveyIds));
    const existingSurveyIds = new Set<string>();
    if (uniqueSurveyIds.length === 0) return existingSurveyIds;
    try {
      for (let i = 0; i < uniqueSurveyIds.length; i += SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE) {
        const batch = uniqueSurveyIds.slice(i, i + SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE);
        const surveys = await client.survey.findMany({
          where: { workspaceId, id: { in: batch }, ...andVisibleSurveys(visibleSurveyWhere) },
          select: { id: true },
        });
        for (const survey of surveys) {
          existingSurveyIds.add(survey.id);
        }
      }
      return existingSurveyIds;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/**
 * The segment the caller acts on through `workspaceId`, the workspace they work in. A segment belongs to
 * its contact directory and every workspace on it may use it (decision 24), so its own `workspaceId` says
 * nothing about access. One in another directory, or any for a workspace with no directory, is not found.
 */
export const getSegmentInWorkspace = async (
  segmentId: string,
  workspaceId: string
): Promise<TSegmentWithDirectory> => {
  const segment = await getSegment(segmentId);
  if (!(await isSegmentOfWorkspace(segment, workspaceId))) {
    throw new ResourceNotFoundError("segment", segmentId);
  }
  return segment;
};

/**
 * ENG-7269: a private segment is one survey's own targeting, which only that survey's save writes. So a
 * shared segment is never made private (the survey save would then write a segment other surveys use),
 * and a private one connects no further survey unless it becomes shared in the same write ("Save as
 * shared segment").
 */
const assertPrivateSegmentKeepsOwnSurvey = (data: TSegmentUpdateInput, current: TSegment): void => {
  if (!current.isPrivate && data.isPrivate === true) {
    throw new InvalidInputError("A shared segment can't be made private");
  }
  const staysPrivate = current.isPrivate && data.isPrivate !== false;
  if (staysPrivate && data.surveys?.some((surveyId) => !current.surveys.includes(surveyId))) {
    throw new InvalidInputError("A private segment targets only its own survey");
  }
};

/**
 * Whether `workspaceId` may use the segment: it is in the workspace's contact directory (decision 24) and
 * is shared, or is a private one of this workspace's own surveys (the rule of `whereSegmentsOfWorkspace`).
 */
export const isSegmentOfWorkspace = async (
  segment: Pick<TSegmentWithDirectory, "directoryId" | "isPrivate" | "workspaceId">,
  workspaceId: string
): Promise<boolean> => {
  const directory = await getWorkspaceContactDirectory(workspaceId);
  if (segment.directoryId !== directory?.id) return false;
  return isSegmentVisibleToWorkspace(segment, workspaceId);
};

/**
 * The subset of `surveyIds` that are surveys of another workspace on the scope's contact directory (one
 * outside `workspaceScope`, see `TSegmentWorkspaceScope`). A
 * shared segment's survey-interaction filters can name them (decision 24); the editor shows each as
 * "Survey in another workspace" and keeps it. Ids only: the caller may not see those surveys, so their
 * names never leave the server. Empty for a workspace with no directory. Pass `client` to read inside a
 * transaction (the write's re-check under its locks).
 */
export const getOtherWorkspaceSurveyIds = async (
  workspaceScope: TSegmentWorkspaceScope,
  surveyIds: string[],
  client: Prisma.TransactionClient = prisma
): Promise<string[]> => {
  const workspaceIds = workspaceIdsOfScope(workspaceScope);
  validateInputs([workspaceIds, z.array(ZId)], [surveyIds, z.array(ZId)]);
  const uniqueSurveyIds = Array.from(new Set(surveyIds));
  if (uniqueSurveyIds.length === 0) return [];
  // Every workspace of a scope is on the same directory.
  const directory =
    client === prisma
      ? await getWorkspaceContactDirectory(workspaceIds[0])
      : (
          await client.workspace.findUnique({
            where: { id: workspaceIds[0] },
            select: { contactDirectory: { select: { id: true } } },
          })
        )?.contactDirectory;
  if (!directory) return [];
  try {
    const otherWorkspaceSurveyIds: string[] = [];
    for (let i = 0; i < uniqueSurveyIds.length; i += SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE) {
      const batch = uniqueSurveyIds.slice(i, i + SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE);
      // Sequential on purpose: caps concurrent database work, as getSurveyWorkspaceIdMap does.
      const surveys = await client.survey.findMany({
        where: {
          id: { in: batch },
          workspaceId: { notIn: workspaceIds },
          workspace: { contactDirectoryId: directory.id },
        },
        select: { id: true },
      });
      otherWorkspaceSurveyIds.push(...surveys.map((survey) => survey.id));
    }
    return otherWorkspaceSurveyIds;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }
    throw error;
  }
};

/**
 * A survey's private targeting segment: created on its first save, updated on later ones (auto-save may
 * already have made it). ENG-6956: keyed by the survey's id, chosen here (see ZSegmentCreateInput); the
 * caller authorizes `survey.write` on `surveyId`. The update reaches only a private segment no other
 * survey uses. `createSegment` retries the whole write once, in a fresh transaction, when no stored tree was
 * given and a concurrent first save wins the unique key: a clash aborts the transaction it happens in, so
 * the retry can't be here. With a stored tree, a clash is a conflict instead.
 *
 * ENG-7756: `directoryId` is the directory the caller's reference guard checked, rather than one read
 * again here, so the guard and the write can't land in different directories. `expectedFilters` is the
 * stored tree the guard compared against: the update lands only while it is still stored, so a concurrent
 * write that removed a reference can't have it put back (the update misses, and the create clashes).
 * `client` is the transaction that holds it (`createSegment`).
 */
const upsertPrivateSegment = async (
  {
    workspaceId,
    surveyId,
    description,
    filters,
  }: Pick<TSegmentCreateInput, "workspaceId" | "surveyId" | "description" | "filters">,
  directoryId: string | null,
  client: Prisma.TransactionClient = prisma,
  expectedFilters?: TBaseFilters
) => {
  // ENG-7269: a private segment another segment already nests (data from before that was refused) keeps
  // its filters: changing them would change the audience of every survey on the nesting segment.
  const existing = await client.segment.findUnique({
    where: privateSegmentKey(workspaceId, directoryId, surveyId),
    select: { id: true, isPrivate: true, filters: true },
  });
  if (
    existing?.isPrivate &&
    !isDeepStrictEqual(existing.filters, filters) &&
    (await isNestedByAnotherSegment(existing.id, client))
  ) {
    throw new InvalidInputError(PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE);
  }

  // ENG-7746: the attribute keys the filters name are held until the commit, so a key delete can't land
  // between the write and its own check for segments using the key; one gone since refuses the save. The
  // stored filters are re-read under the segment's row lock, not taken from `existing`. A shared segment
  // holding the title is never rewritten (the create below clashes), so it exempts nothing.
  if (directoryId) {
    await holdSegmentFilterAttributeKeys(client, {
      directoryId,
      filters,
      segmentId: existing?.isPrivate ? existing.id : undefined,
    });
  }

  const row = await client.segment.upsert({
    // A shared segment holding the title, or a private one other surveys also use (only possible
    // through older bugs), is not this survey's to rewrite: the create clashes and the save is refused.
    where: {
      ...privateSegmentKey(workspaceId, directoryId, surveyId),
      isPrivate: true,
      surveys: { every: { id: surveyId } },
      ...(expectedFilters && {
        filters: { equals: expectedFilters as unknown as Prisma.InputJsonValue },
      }),
    },
    create: {
      workspaceId,
      directoryId,
      title: surveyId,
      description,
      isPrivate: true,
      filters,
      surveys: { connect: { id: surveyId } },
    },
    update: { description, filters, surveys: { connect: { id: surveyId } } },
    select: selectSegment,
  });

  // Checked against a stored tree: if this created a row instead of updating the one this transaction read,
  // the row the baseline named is gone, and the create would put back references its deletion removed. A row
  // re-created with the same tree is updated in place — it stores what was checked, so nothing is refused.
  if (expectedFilters && existing?.id !== row.id) throw new SegmentSurveysChangedError();

  return row;
};

/**
 * ENG-7756: the filters a survey's private segment stores now, for the create that upserts it. Only the
 * references a write adds are checked (`assertNoAddedPrivateSegmentReferences`), so this is its baseline:
 * a tree that already nests a private segment stays saveable. `undefined` when there is no row this survey
 * may rewrite — none yet, a shared one holding the title, or a private one another survey also uses (the
 * last two only through older bugs) — which the create then clashes with, so the caller answers the title
 * error rather than a changed segment.
 *
 * Takes a directory: the create that uses it is pinned to that directory (`expectedDirectoryId`), so the
 * row read is the row written. A workspace with none is checked as new instead — the create may follow it
 * into a directory, and this key would then name a row in a directory it has left.
 */
export const getPrivateSegmentFilters = async (
  workspaceId: string,
  directoryId: string,
  surveyId: string
): Promise<TBaseFilters | undefined> => {
  const segment = await prisma.segment.findUnique({
    // The row the upsert updates: a shared segment, or a private one another survey also uses, is not this
    // survey's to rewrite.
    where: {
      ...privateSegmentKey(workspaceId, directoryId, surveyId),
      isPrivate: true,
      surveys: { every: { id: surveyId } },
    },
    select: { filters: true },
  });
  return segment ? (segment.filters as TBaseFilters) : undefined;
};

/**
 * ENG-7756: the contact directory `assertNoAddedPrivateSegmentReferences` checked the new segment's filters
 * against — the directory the segment must therefore land in, so the guard and the write can't read
 * different ones. `null` while the workspace had none.
 */
export type TSegmentCreateOptions = Readonly<{
  expectedDirectoryId: string | null;
  /**
   * ENG-7756: the private segment's stored filters the guard checked the new tree against. With it, the
   * upsert lands only while they are still stored (a concurrent write is a conflict, not an overwrite).
   * Needs the directory they were read from (`expectedDirectoryId`): only then is the row written their row.
   */
  expectedFilters?: TBaseFilters;
}>;

/**
 * ENG-7756: a private create, which upserts the survey's segment (see `upsertPrivateSegment`). Pinned to
 * the directory the guard checked: a workspace that joined another one since the check is refused, and the
 * caller retries with the guard run against the new directory. Checked while the workspace had none, the
 * guard counted every directory of its organization (`hasReachablePrivateSegment`), so reading the
 * directory again here may only land somewhere the check already covered.
 */
const createPrivateSegment = async (
  segmentCreateInput: TSegmentCreateInput,
  { expectedDirectoryId, expectedFilters }: TSegmentCreateOptions
): Promise<TSegment> => {
  const { workspaceId } = segmentCreateInput;

  // A baseline read from a workspace-keyed row could belong to a directory the write has left, and the
  // write would not be conditional on the row it lands in: refuse the coupling rather than write it.
  if (expectedFilters !== undefined && expectedDirectoryId === null) {
    throw new Error("expectedFilters needs the directory the stored tree was read from");
  }

  const write = () =>
    expectedDirectoryId
      ? withWorkspaceDirectory(
          workspaceId,
          (tx, directory) => upsertPrivateSegment(segmentCreateInput, directory.id, tx, expectedFilters),
          { expectedDirectoryId }
        )
      : // Checked while the workspace had none: whatever directory it has now, the write holds it and the
        // keys the filters name in one transaction (ENG-7746).
        prisma.$transaction(async (tx) =>
          upsertPrivateSegment(
            segmentCreateInput,
            (await lockWorkspaceDirectory(tx, workspaceId))?.id ?? null,
            tx
          )
        );

  try {
    return transformPrismaSegment(await write());
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    // Checked against a stored tree: the clash means that tree changed, and the retry would meet it again.
    // Without one, this can be another first save winning the key: retry the whole write once, in a fresh
    // transaction, since a clash aborts the transaction it happens in.
    if (expectedFilters) throw new SegmentSurveysChangedError();
    return transformPrismaSegment(await write());
  }
};

export const createSegment = async (
  segmentCreateInput: TSegmentCreateInput,
  options: TSegmentCreateOptions
): Promise<TSegment> => {
  validateInputs([segmentCreateInput, ZSegmentCreateInput]);

  const { description, filters, isPrivate, surveyId, title, workspaceId } = segmentCreateInput;

  const surveyConnect = surveyId ? { surveys: { connect: { id: surveyId } } } : {};

  try {
    // Awaited: the refusals below (a title a stale write clashes on) are the catch's to map.
    if (isPrivate) return await createPrivateSegment(segmentCreateInput, options);

    // A shared segment belongs to the directory, so a workspace with none cannot make one (decision 13).
    // Written under the workspace's directory lock, with the directory the guard checked expected: a
    // workspace that joined another one since is refused rather than written into unchecked. ENG-7746: the
    // keys the filters name are held until the commit, as a private segment's save does.
    return await withWorkspaceDirectory(
      workspaceId,
      async (tx, directory) => {
        await holdSegmentFilterAttributeKeys(tx, { directoryId: directory.id, filters });
        return insertSharedSegment(tx, {
          directoryId: directory.id,
          workspaceId,
          title,
          description,
          filters,
          ...surveyConnect,
        });
      },
      options.expectedDirectoryId === null ? undefined : { expectedDirectoryId: options.expectedDirectoryId }
    );
  } catch (error) {
    throwSegmentTitleTaken(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

type TSharedSegmentInsert = {
  directoryId: string;
  /** The workspace the segment is made from, recorded as its origin. */
  workspaceId: string;
  title: string;
  description?: string;
  filters: TBaseFilters;
  surveys?: { connect: { id: string } };
};

/** The shared-segment insert both creates share: the title rule (ENG-6956), then the row. */
const insertSharedSegment = async (
  client: Prisma.TransactionClient,
  { directoryId, workspaceId, title, description, filters, surveys }: TSharedSegmentInsert
): Promise<TSegmentWithDirectory> => {
  await assertTitleIsNotSurveyId(directoryId, workspaceId, title, client);
  const segment = await client.segment.create({
    data: { workspaceId, directoryId, title, description, isPrivate: false, filters, surveys },
    select: selectSegment,
  });
  return transformPrismaSegment(segment);
};

/**
 * ENG-7746: a shared segment of `directoryId`, written in the caller's transaction (the v3 create holds the
 * workspace on the directory with `withWorkspaceDirectory`, so it can't land in a directory the workspace
 * moved to meanwhile). The rules of `createSegment`'s shared branch; a title the directory holds throws
 * `InvalidInputError` with `SEGMENT_TITLE_TAKEN_ERROR_MESSAGE`.
 */
export const createSharedSegment = async (
  client: Prisma.TransactionClient,
  input: Omit<TSharedSegmentInsert, "surveys">
): Promise<TSegmentWithDirectory> => {
  validateInputs([input.filters, ZSegmentFilters]);
  try {
    return await insertSharedSegment(client, input);
  } catch (error) {
    throwSegmentTitleTaken(error);
    return rethrowAsDatabaseError(error);
  }
};

/**
 * ENG-7746: locks a shared segment of `directoryId` for the rest of the caller's transaction (`FOR
 * UPDATE`), so the write that follows runs on a fresh snapshot and sees any survey a concurrent attach
 * connected (the attach holds the segment `FOR SHARE` until it commits). False when the directory has no
 * such shared segment.
 */
export const lockSharedSegmentOfDirectory = async (
  tx: Prisma.TransactionClient,
  segmentId: string,
  directoryId: string
): Promise<boolean> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Segment"
    WHERE "id" = ${segmentId} AND "directoryId" = ${directoryId} AND "isPrivate" = false
    FOR UPDATE`;
  return rows.length > 0;
};

/** The segments in `scope` whose filters directly nest `segmentId`, locked `FOR UPDATE` in id order. */
const lockNestingSegments = async (
  tx: Prisma.TransactionClient,
  segmentId: string,
  scope: Prisma.Sql
): Promise<string[]> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "parent"."id" FROM "Segment" AS "parent"
    WHERE ${scope}
      AND "parent"."id" <> ${segmentId}
      AND jsonb_path_exists("parent"."filters", ${NESTS_SEGMENT_PATH}::jsonpath, jsonb_build_object('id', ${segmentId}::text))
    ORDER BY "parent"."id"
    FOR UPDATE OF "parent"`;
  return rows.map(({ id }) => id);
};

/**
 * ENG-7746: locks the segments of `directoryId` whose filters directly nest `segmentId` (`FOR UPDATE`, in
 * id order), for a filter write of `segmentId` that re-checks the surveys it targets through nesting. The
 * lock conflicts with every way a survey gets attached to a nesting segment: the `KEY SHARE` an app, v1 or
 * v2 save takes on it through `Survey.segmentId`, the `FOR SHARE` a v3 attach holds, and an edit of it. So
 * a survey attached to a parent either committed before the re-check reads it or waits for the write.
 * Answers the ids locked. A segment nesting it further up (a grandparent) is not locked: a v3 attach to one
 * holds its whole nested subtree `FOR SHARE`, `segmentId` included, so it waits on the write's own lock.
 */
export const lockSegmentsNestingSegment = async (
  tx: Prisma.TransactionClient,
  segmentId: string,
  directoryId: string
): Promise<string[]> =>
  lockNestingSegments(tx, segmentId, Prisma.sql`"parent"."directoryId" = ${directoryId}`);

/**
 * ENG-7797: {@link lockSegmentsNestingSegment} for an app filter edit, in the scope
 * {@link getSurveyIdsTargetedThroughNesting} reads: the segment's own directory, or its workspace while it
 * has none. The edit's re-check through `tx` then covers every survey attached to a direct parent.
 */
export const lockSegmentsNestingSegmentInItsScope = async (
  tx: Prisma.TransactionClient,
  segmentId: string
): Promise<string[]> => lockNestingSegments(tx, segmentId, inScopeOfSegmentSql("parent", segmentId));

/**
 * A copy of the segment for the survey, in the segment's directory. `workspaceId` is the survey's
 * workspace, recorded as the copy's origin; the caller has checked the segment is in its directory.
 */
export const cloneSegment = async (
  segmentId: string,
  surveyId: string,
  workspaceId: string
): Promise<TSegment> => {
  validateInputs([segmentId, ZId], [surveyId, ZId], [workspaceId, ZId]);

  try {
    const segment = await getSegment(segmentId);
    if (!segment) {
      throw new ResourceNotFoundError("segment", segmentId);
    }

    if (!segment.directoryId) {
      throw new DatabaseError("Segment is not associated with a contact directory");
    }

    // Titles are unique per directory, so the copy's number counts the directory's copies.
    const copyTitles = await prisma.segment.findMany({
      where: {
        directoryId: segment.directoryId,
        title: { startsWith: escapeLikePattern(`Copy of ${segment.title}`) },
      },
      select: { title: true },
    });

    // The next number after the highest "Copy of <title> (n)". Other titles that only start the same
    // ("Copy of <title> Plus") don't count.
    const copyPrefix = `Copy of ${segment.title} (`;
    const suffix =
      copyTitles.reduce((highest, { title }) => {
        if (!title.startsWith(copyPrefix) || !title.endsWith(")")) return highest;
        const number = title.slice(copyPrefix.length, -1);
        return /^\d+$/.test(number) ? Math.max(highest, Number.parseInt(number, 10)) : highest;
      }, 0) + 1;

    // Construct the title for the cloned segment
    const clonedTitle = `Copy of ${segment.title} (${suffix})`;

    // parse the filters and update the user segment
    const parsedFilters = ZSegmentFilters.safeParse(segment.filters);
    if (!parsedFilters.success) {
      throw new ValidationError("Invalid filters");
    }

    // Under the workspace's lock, and only while the segment's directory is still the workspace's: the
    // caller checked that, but a removal committed since must not get a copy into the old directory.
    const segmentDirectoryId = segment.directoryId;
    const clonedSegment = await withWorkspaceDirectory(
      workspaceId,
      (tx) =>
        tx.segment.create({
          data: {
            title: clonedTitle,
            description: segment.description,
            isPrivate: segment.isPrivate,
            workspaceId,
            directoryId: segmentDirectoryId,
            filters: segment.filters,
            surveys: {
              connect: {
                id: surveyId,
              },
            },
          },
          select: selectSegment,
        }),
      { expectedDirectoryId: segmentDirectoryId }
    ).catch((error: unknown) => {
      // The workspace no longer reaches the segment.
      if (error instanceof ContactDirectoryMissingError)
        throw new ResourceNotFoundError("segment", segmentId);
      throw error;
    });

    return transformPrismaSegment(clonedSegment);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * ENG-7269: what nests a segment, in one definition shared with `collectNestedSegmentIds` (helper.ts): any
 * object of a filter tree with `type: "segment"` and a string `segmentId`, at any depth. A well-formed
 * `segment` filter's `root` is such an object; matching malformed ones too (a draft save stores its tree
 * unchecked) fails closed, and the write paths refuse adding one that names a private segment.
 */
// `strict`: lax mode would unwrap arrays in the comparisons and count `segmentId: ["…"]` as nesting, which
// the code's rule (and evaluation) does not.
const NESTS_SEGMENT_PATH = 'strict $.** ? (@.type == "segment" && @.segmentId == $id)';
const NESTED_SEGMENT_IDS_PATH =
  'strict $.** ? (@.type == "segment" && @.segmentId.type() == "string").segmentId';

/**
 * The segments that can nest `segmentId`, as a condition on `alias`: those of its contact directory, whose
 * shared segments every workspace on it uses (decision 24), or of its workspace while it has none (decision
 * 3, as `whereSegmentsOfDirectoryOrWorkspace`). Read from the segment's own row, so a shared segment made
 * in another workspace of the directory is scoped to the directory, not to the caller's workspace.
 */
const inScopeOfSegmentSql = (alias: string, segmentId: string): Prisma.Sql => {
  const column = (name: string) => Prisma.raw(`"${alias}"."${name}"`);
  return Prisma.sql`(
    ${column("directoryId")} = (SELECT "directoryId" FROM "Segment" WHERE "id" = ${segmentId})
    OR ${column("workspaceId")} = (
      SELECT "workspaceId" FROM "Segment" WHERE "id" = ${segmentId} AND "directoryId" IS NULL
    )
  )`;
};

/** Whether another segment in `segmentId`'s scope nests it, as an SQL condition. */
const nestedByAnotherSegmentSql = (segmentId: string): Prisma.Sql => Prisma.sql`
  EXISTS (
    SELECT 1 FROM "Segment" AS "other"
    WHERE ${inScopeOfSegmentSql("other", segmentId)}
      AND "other"."id" <> ${segmentId}
      AND jsonb_path_exists("other"."filters", ${NESTS_SEGMENT_PATH}::jsonpath, jsonb_build_object('id', ${segmentId}::text))
  )`;

const rethrowAsDatabaseError = (error: unknown): never => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    throw new DatabaseError(error.message);
  }
  throw error;
};

const SEGMENT_ASSOCIATED_WITH_SURVEY_MESSAGE = "Cannot delete a segment that is associated with a survey";
const SEGMENT_NESTED_BY_ANOTHER_MESSAGE = "Cannot delete a segment that another segment's filters use";

/**
 * ENG-7269: whether another segment of its directory (or of its workspace while it has none) nests
 * `segmentId` in its filters. Matched in Postgres, so no filter tree is read into memory; the
 * `directoryId` and `workspaceId` indexes scope the scan.
 */
export const isNestedByAnotherSegment = async (
  segmentId: string,
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  // Called with stored ids only (a segment row's, or a survey's own segment), so not re-validated here.
  try {
    const [row] = await client.$queryRaw<{ nested: boolean }[]>`
      SELECT ${nestedByAnotherSegmentSql(segmentId)} AS "nested"
    `;
    return row?.nested === true;
  } catch (error) {
    return rethrowAsDatabaseError(error);
  }
};

/**
 * Deletes a segment only while it is unused: no survey links it and (ENG-7269) no other segment nests it,
 * since deleting a nested one would leave that filter dangling and its surveys would reach nobody. Both
 * conditions are in the DELETE's own `WHERE`, so a link or a nesting made meanwhile keeps the segment.
 * `privateOnly` also requires the segment to be private, and `workspaceId`, when set, the workspace it was
 * made in. Returns whether a row was deleted.
 */
const deleteSegmentIfUnused = async (
  segmentId: string,
  workspaceId: string | null,
  { privateOnly }: { privateOnly: boolean },
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  const deleted = await client.$executeRaw`
    DELETE FROM "Segment" AS "target"
    WHERE "target"."id" = ${segmentId}
      AND (${workspaceId}::text IS NULL OR "target"."workspaceId" = ${workspaceId})
      ${privateOnly ? Prisma.sql`AND "target"."isPrivate" = true` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "Survey" WHERE "Survey"."segmentId" = "target"."id")
      AND NOT ${nestedByAnotherSegmentSql(segmentId)}
  `;
  return deleted > 0;
};

/**
 * Deletes a survey's private segment once it is unused (see `deleteSegmentIfUnused`): survey delete,
 * leaving app targeting, and loading another segment. A nested one is kept (legacy data: nesting a private
 * segment is refused now). Returns whether it was deleted.
 */
export const deletePrivateSegmentIfUnused = async (
  segmentId: string,
  workspaceId: string,
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  // Called with a stored survey's segment and workspace ids only, so not re-validated here.
  try {
    return await deleteSegmentIfUnused(segmentId, workspaceId, { privateOnly: true }, client);
  } catch (error) {
    return rethrowAsDatabaseError(error);
  }
};

/**
 * ENG-7269: the surveys a segment targets through nesting. A `segment` filter is resolved when it is
 * evaluated, so a segment's filters are also part of the targeting of every survey on a segment that nests
 * it, directly or through other segments. Pass `client` to read inside a transaction that holds the
 * nesting segments locked. The nesting edges of the segment's directory (or of its workspace
 * while it has none) are read once (one JSON-path pass per segment), then walked with an equality join
 * (O(depth × edges)); `UNION` stops at a segment already reached, so a cycle ends. Surveys are not scoped
 * to a workspace here: a shared segment reaches surveys of every workspace on its directory, and a legacy
 * link to another workspace stays in the set. The caller decides which of them its write check covers.
 */
export const getSurveyIdsTargetedThroughNesting = async (
  segmentId: string,
  client: Prisma.TransactionClient = prisma
): Promise<string[]> => {
  validateInputs([segmentId, ZId]);

  try {
    const rows = await client.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE "edges" AS MATERIALIZED (
        SELECT DISTINCT "parent"."id" AS "parentId", "child" #>> '{}' AS "childId"
        FROM "Segment" AS "parent",
          jsonb_path_query("parent"."filters", ${NESTED_SEGMENT_IDS_PATH}::jsonpath) AS "child"
        WHERE ${inScopeOfSegmentSql("parent", segmentId)}
      ),
      "nesting" ("id") AS (
        SELECT ${segmentId}::text
        UNION
        SELECT "edges"."parentId" FROM "edges" JOIN "nesting" ON "edges"."childId" = "nesting"."id"
      )
      SELECT "Survey"."id"
      FROM "Survey"
      JOIN "nesting" ON "Survey"."segmentId" = "nesting"."id"
      WHERE "nesting"."id" <> ${segmentId}
    `;
    return rows.map((row) => row.id);
  } catch (error) {
    return rethrowAsDatabaseError(error);
  }
};

/**
 * Deletes a segment no survey uses and no other segment nests (ENG-7269), with both conditions in the
 * DELETE's own `WHERE` (`deleteSegmentIfUnused`). A refusal names the condition that held.
 */
export const deleteSegment = async (
  segmentId: string,
  client: Prisma.TransactionClient = prisma
): Promise<TSegment> => {
  validateInputs([segmentId, ZId]);

  try {
    // Read through `client`, so a caller's transaction (which may hold the segment locked) sees it as of now.
    const currentSegment =
      client === prisma
        ? await getSegment(segmentId)
        : await client.segment
            .findUnique({ where: { id: segmentId }, select: selectSegment })
            .then((row) => (row ? transformPrismaSegment(row) : null));
    if (!currentSegment) {
      throw new ResourceNotFoundError("segment", segmentId);
    }
    if (currentSegment.surveys?.length) {
      throw new OperationNotAllowedError(SEGMENT_ASSOCIATED_WITH_SURVEY_MESSAGE);
    }

    if (await deleteSegmentIfUnused(segmentId, currentSegment.workspaceId, { privateOnly: false }, client)) {
      return currentSegment;
    }

    // Nothing deleted: say why, as of now.
    const now = await client.segment.findUnique({
      where: { id: segmentId },
      select: { _count: { select: { surveys: true } } },
    });
    if (!now) throw new ResourceNotFoundError("segment", segmentId);
    throw new OperationNotAllowedError(
      now._count.surveys > 0 ? SEGMENT_ASSOCIATED_WITH_SURVEY_MESSAGE : SEGMENT_NESTED_BY_ANOTHER_MESSAGE
    );
  } catch (error) {
    return rethrowAsDatabaseError(error);
  }
};

export const resetSegmentInSurvey = async (surveyId: string): Promise<TSegment> => {
  validateInputs([surveyId, ZId]);

  const survey = await getSurvey(surveyId);
  if (!survey) {
    throw new ResourceNotFoundError("survey", surveyId);
  }

  const directoryId = await getWorkspaceContactDirectoryId(survey.workspaceId);

  try {
    return await prisma.$transaction(async (tx) => {
      // for this survey, does a private segment already exist. Titles are unique per directory only, so
      // another directory can hold a private segment titled with this survey's id (ENG-7389).
      const segment = await tx.segment.findFirst({
        where: {
          ...whereSegmentsOfDirectoryOrWorkspace(directoryId, survey.workspaceId),
          title: surveyId,
          isPrivate: true,
        },
        select: selectSegment,
      });

      // if a private segment already exists, connect it to the survey
      if (segment) {
        // ENG-7269: a private segment other surveys also use (older bugs, ENG-6957) is their targeting too;
        // the caller authorized this survey only.
        if (segment.surveys.some((linked) => linked.id !== surveyId)) {
          throw new InvalidInputError(PRIVATE_SEGMENT_SHARED_WITH_OTHER_SURVEYS_MESSAGE);
        }
        // ENG-7269: emptying the filters of a private segment another segment nests would change the
        // audience of every survey on the nesting segment.
        if (
          Array.isArray(segment.filters) &&
          segment.filters.length > 0 &&
          (await isNestedByAnotherSegment(segment.id, tx))
        ) {
          throw new InvalidInputError(PRIVATE_SEGMENT_NESTED_ELSEWHERE_MESSAGE);
        }

        await tx.survey.update({
          where: { id: surveyId },
          data: { segment: { connect: { id: segment.id } } },
        });

        // reset the filters, only while no other survey uses the segment (repeated in the write)
        const updatedSegment = await tx.segment
          .update({
            where: { id: segment.id, surveys: { every: { id: surveyId } } },
            data: { filters: [] },
            select: selectSegment,
          })
          .catch((error: unknown) => {
            // This write's guard missed: another survey was linked to the segment since the read.
            if (isPrismaKnownRequestError(error, PrismaErrorType.RecordNotFound)) {
              throw new InvalidInputError(PRIVATE_SEGMENT_SHARED_WITH_OTHER_SURVEYS_MESSAGE);
            }
            throw error;
          });

        return transformPrismaSegment(updatedSegment);
      } else {
        // This case should never happen because a private segment with the title of the surveyId
        // should always exist. But, handling it just in case.

        // if a private segment does not exist, create one
        // The title is unique per directory, so a shared segment holding it is not this survey's targeting:
        // refuse (ENG-7561), don't fail as a database fault.
        const newPrivateSegment = await tx.segment
          .create({
            data: {
              title: surveyId,
              isPrivate: true,
              filters: [],
              surveys: { connect: { id: surveyId } },
              workspaceId: survey.workspaceId,
              directoryId,
            },
            select: selectSegment,
          })
          .catch((error: unknown) => {
            if (isUniqueConstraintError(error)) {
              throw new InvalidInputError(SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE);
            }
            throw error;
          });

        return transformPrismaSegment(newPrivateSegment);
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

/**
 * Batched lookup of the owning workspace for a set of surveys, used to keep segment↔survey links
 * within one workspace (ENG-1920). Ids are deduplicated and queried in bounded batches — one query
 * per batch rather than one per id, so the non-N+1 shape is preserved without letting a
 * caller-controlled array size the SQL parameter payload (ENG-2004). Batches run sequentially: the
 * point is to cap concurrent database work, not to fan it out. Missing ids are simply absent from
 * the returned map.
 */
export const getSurveyWorkspaceIdMap = reactCache(
  async (surveyIds: string[]): Promise<Map<string, string>> => {
    const uniqueSurveyIds = Array.from(new Set(surveyIds));
    const workspaceIdBySurveyId = new Map<string, string>();

    if (uniqueSurveyIds.length === 0) {
      return workspaceIdBySurveyId;
    }

    try {
      for (let i = 0; i < uniqueSurveyIds.length; i += SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE) {
        const batch = uniqueSurveyIds.slice(i, i + SURVEY_WORKSPACE_LOOKUP_BATCH_SIZE);
        const surveys = await prisma.survey.findMany({
          where: { id: { in: batch } },
          select: { id: true, workspaceId: true },
        });

        for (const survey of surveys) {
          workspaceIdBySurveyId.set(survey.id, survey.workspaceId);
        }
      }

      return workspaceIdBySurveyId;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

export type TSegmentUpdateOptions = Readonly<{
  /**
   * ENG-7269: the survey ids the caller was authorized to target. The write lands only while the segment
   * is connected to no survey outside this set, so a survey connected after the caller's check refuses
   * the write instead of being retargeted unawares.
   */
  connectedSurveyIds?: ReadonlyArray<string>;
  /**
   * ENG-7269: the stored filters a filter change was checked against. The write lands only while they are
   * still stored, so an edit made since the check (a reference removed, say) isn't silently overwritten.
   */
  expectedFilters?: TBaseFilters;
  /**
   * ENG-7746: the `updatedAt` the caller read (the v3 `expectedUpdatedAt` precondition, ADR 0035). The
   * write lands only while it is still stored.
   */
  expectedUpdatedAt?: Date;
  /**
   * ENG-7539: the privacy the caller's Restricted-survey check was judged by (a private segment may name
   * its own survey). The write lands only while it is still stored, so a segment made shared since the
   * check can't take a reference only its private state allowed.
   */
  expectedIsPrivate?: boolean;
}>;

/**
 * ENG-7269: the guarded update's `where`. Each guard the caller passes is repeated in the write, so a
 * survey connected, or a filter change made, since the caller's checks makes the write match no row.
 */
const guardedSegmentWhere = (
  segmentId: string,
  { connectedSurveyIds, expectedFilters, expectedUpdatedAt, expectedIsPrivate }: TSegmentUpdateOptions
): SegmentWhereUniqueInput => ({
  id: segmentId,
  ...(expectedUpdatedAt && { updatedAt: expectedUpdatedAt }),
  ...(expectedIsPrivate !== undefined && { isPrivate: expectedIsPrivate }),
  ...(expectedFilters && { filters: { equals: expectedFilters as unknown as Prisma.InputJsonValue } }),
  ...(connectedSurveyIds && {
    surveys: { every: { id: { in: [...new Set(connectedSurveyIds)] } } },
  }),
});

/** A guarded update that matched no row: the segment is gone (404), or it changed under the caller (409). */
const throwGuardedUpdateMiss = async (
  segmentId: string,
  client: Prisma.TransactionClient = prisma
): Promise<never> => {
  const existing = await client.segment.findUnique({ where: { id: segmentId }, select: { id: true } });
  if (!existing) throw new ResourceNotFoundError("segment", segmentId);
  throw new SegmentSurveysChangedError();
};

/** The segment as the caller's transaction reads it; `getSegment` is react-cached and reads the pool. */
const readSegmentForUpdate = async (
  client: Prisma.TransactionClient,
  segmentId: string
): Promise<TSegmentWithDirectory> => {
  const row = await client.segment.findUnique({ where: { id: segmentId }, select: selectSegment });
  if (!row) throw new ResourceNotFoundError("segment", segmentId);
  return transformPrismaSegment(row);
};

export const updateSegment = async (
  segmentId: string,
  data: TSegmentUpdateInput,
  guards: TSegmentUpdateOptions = {},
  /**
   * Where the write runs: a caller's transaction (the v3 update, which holds the segment locked). Without
   * one, a filter change runs in a transaction of its own, to hold the attribute keys it names.
   */
  client?: Prisma.TransactionClient
): Promise<TSegment> => {
  validateInputs([segmentId, ZId], [data, ZSegmentUpdateInput]);

  try {
    let updatedInput: Prisma.SegmentUpdateInput = {
      ...data,
      surveys: undefined,
    };

    if (data.surveys) {
      updatedInput = {
        ...data,
        surveys: {
          connect: data.surveys.map((surveyId) => ({ id: surveyId })),
        },
      };
    }

    // Every query of a caller's transaction goes through it (CODING_STANDARDS, Prisma): a read on the
    // global client would take a second pool connection while the transaction holds its locks.
    const currentSegment = client
      ? await readSegmentForUpdate(client, segmentId)
      : await getSegment(segmentId);

    assertPrivateSegmentKeepsTitle(data, currentSegment);
    assertPrivateSegmentKeepsOwnSurvey(data, currentSegment);
    if (needsSurveyIdTitleCheck(data, currentSegment)) {
      await assertTitleIsNotSurveyId(
        currentSegment.directoryId,
        currentSegment.workspaceId,
        data.title ?? currentSegment.title,
        client ?? prisma
      );
    }

    // ENG-7746: a filter change holds the attribute keys it names until the commit, so a key delete waits
    // and then sees this segment using the key (409); a key the change adds that is gone refuses it.
    const { directoryId } = currentSegment;
    const write = async (tx: Prisma.TransactionClient) => {
      if (data.filters && directoryId) {
        await holdSegmentFilterAttributeKeys(tx, { directoryId, filters: data.filters, segmentId });
      }
      return tx.segment.update({
        where: guardedSegmentWhere(segmentId, guards),
        data: updatedInput,
        select: selectSegment,
      });
    };
    const segment =
      client || !data.filters || !directoryId
        ? await write(client ?? prisma)
        : await prisma.$transaction(write);

    return transformPrismaSegment(segment);
  } catch (error) {
    throwSegmentTitleTaken(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (
        error.code === "P2025" &&
        (guards.connectedSurveyIds || guards.expectedFilters || guards.expectedUpdatedAt)
      ) {
        await throwGuardedUpdateMiss(segmentId, client);
      }
      throw new DatabaseError(error.message);
    }

    throw error;
  }
};

export const getSegmentsByAttributeKey = reactCache(async (workspaceId: string, attributeKey: string) => {
  validateInputs([workspaceId, ZId], [attributeKey, ZString]);

  try {
    const directory = await getWorkspaceContactDirectory(workspaceId);
    if (!directory) return [];

    const segments = await prisma.segment.findMany({
      where: whereSegmentsOfWorkspace(workspaceId, directory.id),
      select: selectSegment,
    });

    // search for contactAttributeKey in the filters
    const clonedSegments = structuredClone(segments);

    const filteredSegments = clonedSegments.filter(({ filters }: Pick<TSegment, "filters">) =>
      searchForAttributeKeyInSegment(filters, attributeKey)
    );

    return filteredSegments;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      throw new DatabaseError(error.message);
    }

    throw error;
  }
});
