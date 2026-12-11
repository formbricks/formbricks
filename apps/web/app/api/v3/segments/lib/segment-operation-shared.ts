import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TBaseFilters, TSegment } from "@formbricks/types/segment";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  type TV3ContactDirectoryContents,
  type TV3ContactDirectoryContentsAccessLevel,
  requireV3ContactDirectoryContentsWrite,
} from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  type InvalidParam,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveV3SurveyTargetingActor } from "@/app/api/v3/surveys/visibility-context";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { isDeadlockError } from "@/lib/utils/prisma-deadlock";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { TARGETS_UNWRITABLE_SURVEYS_MESSAGE } from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import {
  selectSegment,
  selectSegmentForWorkspaces,
  transformPrismaSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import type { TV3SegmentResource } from "../serializers";
import { findV3SegmentFilterReferenceIssues, lockV3SegmentFilterReferences } from "./filter-references";
import { serializeV3SegmentsForReader } from "./visible-segments";

/**
 * What the v3 single-segment operations (`segment-operations.ts`) share: their context, the gate, the
 * caller's view of surveys and workspaces, reading a segment as the reader sees it and as stored, and how
 * a write's refusal and anything unexpected are answered.
 */

export type TV3SegmentOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

export type TReader = {
  readableWorkspaceIds: readonly string[];
  directoryId: string;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
};

export const recordAudit = (
  auditLog: TV3AuditLog | undefined,
  organizationId: string,
  targetId: string,
  objects: { oldObject?: TSegment; newObject?: TSegment }
): void => {
  if (!auditLog) return;
  auditLog.organizationId = organizationId;
  auditLog.targetId = targetId;
  if (objects.oldObject !== undefined) auditLog.oldObject = objects.oldObject;
  if (objects.newObject !== undefined) auditLog.newObject = objects.newObject;
};

/** The gate, and for a write the per-workspace budget (`requireV3ContactDirectoryContentsWrite`). */
export const authorize = (
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  { authentication, requestId, instance }: TV3SegmentOperationContext
): Promise<Response | TV3ContactDirectoryContents> =>
  requireV3ContactDirectoryContentsWrite(authentication, contactDirectoryId, level, requestId, instance);

/** The caller in visibility terms, and the surveys it may see. */
export const resolveActor = async (
  authentication: TV3Authentication,
  organizationId: string
): Promise<{ actor: TSurveyActorContext; visibleSurveyWhere: Prisma.SurveyWhereInput }> => {
  const actor = await resolveV3SurveyTargetingActor(authentication, organizationId);
  return { actor, visibleSurveyWhere: buildVisibleSurveyWhere(actor) };
};

/**
 * The linked workspaces a writer can read: a segment is answered, and its hidden survey ids restored on
 * save, as the caller's read showed it, which spans those workspaces (a writer's are among them). Fails
 * closed to the writable ones.
 */
export const readableLinkedWorkspaceIds = async (
  authentication: TV3Authentication,
  access: TV3ContactDirectoryContents
): Promise<[string, ...string[]]> => {
  const actor = getV3AuthorizationActor(authentication);
  if (!actor) return access.workspaceIds;
  const readable = await lookupAuthorizedWorkspaceIdsAmong(
    actor,
    "read",
    prisma.workspace
      .findMany({ where: { contactDirectoryId: access.contactDirectoryId }, select: { id: true } })
      .then((rows) => rows.map(({ id }) => id))
  );
  const all = new Set([...access.workspaceIds, ...readable]);
  // Code-unit order, not locale order: ids are ASCII and the order must be the same everywhere.
  const [first, ...rest] = [...all].sort((a, b) => Number(a > b) - Number(a < b));
  return [first ?? access.workspaceIds[0], ...rest];
};

/** One shared segment of the directory as the reader may see it, or null. */
export const readSegmentForReader = async (
  segmentId: string,
  reader: TReader
): Promise<TV3SegmentResource | null> => {
  const row = await prisma.segment.findFirst({
    where: { id: segmentId, directoryId: reader.directoryId, isPrivate: false },
    select: selectSegmentForWorkspaces(reader.readableWorkspaceIds, reader.visibleSurveyWhere),
  });
  if (!row) return null;
  const [resource] = await serializeV3SegmentsForReader([row], reader);
  return resource;
};

/** One shared segment of the directory as stored (every survey it targets), for the write checks. */
export const readStoredSegment = async (
  segmentId: string,
  directoryId: string,
  client: Prisma.TransactionClient = prisma
) => {
  const row = await client.segment.findFirst({
    where: { id: segmentId, directoryId, isPrivate: false },
    select: selectSegment,
  });
  return row ? transformPrismaSegment(row) : null;
};

export const invalidSegment = (
  { requestId, instance }: TV3SegmentOperationContext,
  detail: string,
  invalidParams?: InvalidParam[]
): Response =>
  problemUnprocessableContent(requestId, detail, {
    ...(invalidParams ? { invalid_params: invalidParams } : {}),
    instance,
  });

/** An attribute key or nested segment the filters add was deleted between the reference check and the write. */
export class SegmentFilterKeyGoneError extends Error {
  constructor(readonly issues: InvalidParam[]) {
    super("The segment's filters failed validation");
    this.name = "SegmentFilterKeyGoneError";
  }
}

/**
 * Two segment writes locked each other's segments (40P01): one nests the other's segment while the other
 * nests (or is nested by) its own. Postgres aborted this one; the other went through, so a retry
 * re-checks against what it wrote.
 */
export class SegmentWriteContendedError extends Error {
  constructor() {
    super("Another write changed a segment this one reads at the same time. Re-read the segment and retry.");
    this.name = "SegmentWriteContendedError";
  }
}

/**
 * ENG-7269: the re-check under the write's locks found a survey the caller can't write targeted through
 * nesting (one attached to a parent after the pre-check). Answered as the pre-check answers it.
 */
export class SegmentTargetsUnwritableSurveysError extends Error {
  constructor() {
    super(TARGETS_UNWRITABLE_SURVEYS_MESSAGE);
    this.name = "SegmentTargetsUnwritableSurveysError";
  }
}

/** Runs a lock step of a segment write, answering a deadlock as {@link SegmentWriteContendedError}. */
export const asContendedOnDeadlock = async <T>(step: () => Promise<T>): Promise<T> => {
  try {
    return await step();
  } catch (error) {
    if (isDeadlockError(error)) throw new SegmentWriteContendedError();
    throw error;
  }
};

/**
 * ENG-7746: in the write's transaction, holds the attribute keys and nested segments the filters add
 * (`lockV3SegmentFilterReferences`), so a concurrent key or segment delete waits and then refuses (409),
 * or the write sees the reference gone (422).
 */
export const lockAddedFilterReferences = async (
  tx: Prisma.TransactionClient,
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  directoryId: string
): Promise<void> => {
  const issues = await asContendedOnDeadlock(() =>
    lockV3SegmentFilterReferences(tx, filters, storedFilters, directoryId)
  );
  if (issues.length > 0) throw new SegmentFilterKeyGoneError(issues);
};

/** A write's expected refusal as this API answers it; anything else is rethrown. */
export const refusalResponse = (error: unknown, context: TV3SegmentOperationContext): Response => {
  const { requestId, instance } = context;
  if (error instanceof SegmentFilterKeyGoneError) {
    return invalidSegment(context, error.message, error.issues);
  }
  if (error instanceof InvalidInputError) {
    if (error.message === SEGMENT_TITLE_TAKEN_ERROR_MESSAGE) {
      return problemConflict(
        requestId,
        "A segment with this title already exists in this contact directory.",
        instance,
        { code: "segment_title_taken" }
      );
    }
    return invalidSegment(context, error.message);
  }
  if (error instanceof SegmentTargetsUnwritableSurveysError) {
    return problemForbidden(requestId, TARGETS_UNWRITABLE_SURVEYS_MESSAGE, instance);
  }
  if (error instanceof SegmentWriteContendedError) {
    return problemConflict(requestId, error.message, instance);
  }
  if (error instanceof SegmentSurveysChangedError) {
    return problemConflict(
      requestId,
      "The segment changed since it was read. Re-read the segment and retry.",
      instance
    );
  }
  // The workspace the write went through left the directory meanwhile: the uniform 403.
  if (error instanceof ContactDirectoryMissingError) return problemForbidden(requestId, undefined, instance);
  throw error;
};

/** Anything unexpected, mapped (and logged) the way every v3 operation maps it. */
export const failure = (
  error: unknown,
  operation: string,
  { requestId, instance }: TV3SegmentOperationContext,
  log: ReturnType<typeof logger.withContext>
): Response => mapV3ThrownError(error, { log, requestId, instance, operation: `segments.${operation}` });

/** The attribute keys and nested segments `filters` adds must be the directory's: 422 naming each one. */
export const referenceProblem = async (
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  directoryId: string,
  context: TV3SegmentOperationContext
): Promise<Response | null> => {
  const issues = await findV3SegmentFilterReferenceIssues(filters, storedFilters, directoryId);
  return issues.length > 0
    ? invalidSegment(context, "The segment's filters failed validation", issues)
    : null;
};
