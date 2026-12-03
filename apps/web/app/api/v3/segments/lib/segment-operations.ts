import "server-only";
import { isDeepStrictEqual } from "node:util";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import type { TBaseFilters, TSegment, TSegmentUpdateInput } from "@formbricks/types/segment";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import {
  type TV3ContactDirectoryContents,
  type TV3ContactDirectoryContentsAccessLevel,
  requireV3ContactDirectoryContentsWrite,
} from "@/app/api/v3/lib/contact-directory-contents";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  type InvalidParam,
  createdResponse,
  noContentResponse,
  problemConflict,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { resolveV3SurveyTargetingActor } from "@/app/api/v3/surveys/visibility-context";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  ContactDirectoryMissingError,
  withWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  SEGMENT_TITLE_TAKEN_ERROR_MESSAGE,
  SegmentSurveysChangedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  TARGETS_UNWRITABLE_SURVEYS_MESSAGE,
  assertNewSegmentFilters,
  hasUnwritableTargetedSurveys,
  prepareEditedSegmentFilters,
} from "@/modules/ee/contacts/segments/lib/segment-write-rules";
import {
  createSharedSegment,
  deleteSegment,
  getSurveyIdsTargetedThroughNesting,
  lockSharedSegmentOfDirectory,
  selectSegment,
  selectSegmentForWorkspaces,
  transformPrismaSegment,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import type { TV3SegmentResource } from "../serializers";
import { findV3SegmentFilterReferenceIssues, lockV3SegmentFilterAttributeKeys } from "./filter-references";
import { serializeV3SegmentsForReader } from "./visible-segments";
import type { TV3CreateSegmentBody, TV3PatchSegmentBody } from "./write-schemas";

/**
 * The v3 single-segment operations (ENG-7746): read, create, update and delete a shared segment of a
 * contact directory (ADR 0065). The REST routes and the MCP tools both call them, so every outcome is a
 * `Response`.
 *
 * Order, for every operation: the directory-contents gate (`requireV3ContactDirectoryContents`: read or
 * write on any workspace linked to the directory, then the Contacts licence, which is the app's
 * advanced-targeting licence), then for a write the per-workspace budget the app charges segment writes
 * (`actions.stateMutation`), then the data. An unknown directory, one the caller can't reach, a segment
 * of another directory and a survey's own private segment all answer the same 403.
 *
 * The rules are the app's (`segment-write-rules`, which the internal segment routes call too), applied to
 * every linked workspace the caller may write instead of the one page the app acts from: a survey id a
 * write adds must be a survey of one of those workspaces the caller sees; editing a segment needs
 * `survey.write` on every survey of those workspaces it targets, directly or through a segment that nests
 * it (ENG-7269), while a writer in any workspace of the directory may edit a shared segment (decision 24);
 * the filters may not read a survey hidden from the caller (ENG-6870). This API also checks what the app's
 * editor only offers: attribute keys and nested segments must be the directory's (`filter-references`).
 *
 * Every write runs in a transaction that holds a writable linked workspace on the directory
 * (`withWorkspaceDirectory`), so a write never lands after the workspace it was authorized through left
 * the directory, and an update or delete holds the segment `FOR UPDATE`, so the guards in its `WHERE` see
 * a survey a concurrent attach connected.
 */

export type TV3SegmentOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

type TSegmentAddress = { contactDirectoryId: string; segmentId: string };

type TReader = {
  readableWorkspaceIds: readonly string[];
  directoryId: string;
  visibleSurveyWhere: Prisma.SurveyWhereInput;
};

const segmentPath = (directoryId: string, segmentId: string) =>
  `/api/v3/contact-directories/${directoryId}/segments/${segmentId}`;

const recordAudit = (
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
const authorize = (
  contactDirectoryId: string,
  level: TV3ContactDirectoryContentsAccessLevel,
  { authentication, requestId, instance }: TV3SegmentOperationContext
): Promise<Response | TV3ContactDirectoryContents> =>
  requireV3ContactDirectoryContentsWrite(authentication, contactDirectoryId, level, requestId, instance);

/** The caller in visibility terms, and the surveys it may see. */
const resolveActor = async (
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
const readableLinkedWorkspaceIds = async (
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
  const [first, ...rest] = [...all].sort();
  return [first ?? access.workspaceIds[0], ...rest];
};

/** One shared segment of the directory as the reader may see it, or null. */
const readSegmentForReader = async (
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
const readStoredSegment = async (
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

const invalidSegment = (
  { requestId, instance }: TV3SegmentOperationContext,
  detail: string,
  invalidParams?: InvalidParam[]
): Response =>
  problemUnprocessableContent(requestId, detail, {
    ...(invalidParams ? { invalid_params: invalidParams } : {}),
    instance,
  });

/** An attribute key the filters add was deleted between the reference check and the write. */
class SegmentFilterKeyGoneError extends Error {
  constructor(readonly issues: InvalidParam[]) {
    super("The segment's filters failed validation");
    this.name = "SegmentFilterKeyGoneError";
  }
}

/**
 * ENG-7746: in the write's transaction, holds the attribute keys the filters add, so a concurrent key
 * delete waits and then refuses (409), or the write sees the key gone (422).
 */
const lockAddedAttributeKeys = async (
  tx: Prisma.TransactionClient,
  filters: TBaseFilters,
  storedFilters: TBaseFilters,
  directoryId: string
): Promise<void> => {
  const issues = await lockV3SegmentFilterAttributeKeys(tx, filters, storedFilters, directoryId);
  if (issues.length > 0) throw new SegmentFilterKeyGoneError(issues);
};

/** A write's expected refusal as this API answers it; anything else is rethrown. */
const refusalResponse = (error: unknown, context: TV3SegmentOperationContext): Response => {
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
const failure = (
  error: unknown,
  operation: string,
  { requestId, instance }: TV3SegmentOperationContext,
  log: ReturnType<typeof logger.withContext>
): Response => mapV3ThrownError(error, { log, requestId, instance, operation: `segments.${operation}` });

/** The attribute keys and nested segments `filters` adds must be the directory's: 422 naming each one. */
const referenceProblem = async (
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

/**
 * `GET /api/v3/contact-directories/{contactDirectoryId}/segments/{segmentId}`: one shared segment, with
 * its surveys and filters as the caller may see them (the list's rules).
 */
export async function getV3Segment({
  contactDirectoryId,
  segmentId,
  ...context
}: TV3SegmentOperationContext & TSegmentAddress): Promise<Response> {
  const { requestId, instance, authentication } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, segmentId });

  try {
    const access = await authorize(contactDirectoryId, "read", context);
    if (access instanceof Response) return access;

    const { visibleSurveyWhere } = await resolveActor(authentication, access.organizationId);
    const resource = await readSegmentForReader(segmentId, {
      readableWorkspaceIds: access.workspaceIds,
      directoryId: access.contactDirectoryId,
      visibleSurveyWhere,
    });
    if (!resource) return problemForbidden(requestId, undefined, instance);
    return successResponse(resource, { requestId, cache: "private, no-store" });
  } catch (error) {
    return failure(error, "get", context, log);
  }
}

/**
 * `POST /api/v3/contact-directories/{contactDirectoryId}/segments`: create a shared segment. Audited as
 * `created`, with the segment as stored.
 */
export async function createV3Segment({
  contactDirectoryId,
  body,
  ...context
}: TV3SegmentOperationContext & {
  contactDirectoryId: string;
  body: TV3CreateSegmentBody;
}): Promise<Response> {
  const { requestId, instance, authentication, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;
    const directoryId = access.contactDirectoryId;

    const invalidReferences = await referenceProblem(body.filters, [], directoryId, context);
    if (invalidReferences) return invalidReferences;

    const [{ actor, visibleSurveyWhere }, readableWorkspaceIds] = await Promise.all([
      resolveActor(authentication, access.organizationId),
      readableLinkedWorkspaceIds(authentication, access),
    ]);

    let created: TSegment;
    try {
      await assertNewSegmentFilters(body.filters, {
        workspaceScope: access.workspaceIds,
        actor,
        visibleSurveyWhere,
      });
      created = await withWorkspaceDirectory(
        access.workspaceIds[0],
        async (tx) => {
          await lockAddedAttributeKeys(tx, body.filters, [], directoryId);
          return createSharedSegment(tx, {
            directoryId,
            workspaceId: access.workspaceIds[0],
            title: body.title,
            description: body.description ?? undefined,
            filters: body.filters,
          });
        },
        { expectedDirectoryId: directoryId }
      );
    } catch (error) {
      return refusalResponse(error, context);
    }

    recordAudit(auditLog, access.organizationId, created.id, { newObject: created });
    const resource = await readSegmentForReader(created.id, {
      readableWorkspaceIds,
      directoryId,
      visibleSurveyWhere,
    });
    // Deleted between the commit and this read: the uniform 403, as for any segment that is gone.
    if (!resource) return problemForbidden(requestId, undefined, instance);
    return createdResponse(resource, { location: segmentPath(directoryId, created.id), requestId });
  } catch (error) {
    return failure(error, "create", context, log);
  }
}

/** What a patch would change, given the segment as stored; empty when nothing. */
const changedFields = (body: TV3PatchSegmentBody, stored: TSegment) => {
  const data: TSegmentUpdateInput = {};
  if (body.title !== undefined && body.title !== stored.title) data.title = body.title;
  if (body.description !== undefined && body.description !== stored.description) {
    data.description = body.description;
  }
  // Filters sent back unchanged are not written: a rename must not put back filters someone else changed
  // since this request read them, without the checks a filter change gets.
  const filters =
    body.filters !== undefined && !isDeepStrictEqual(body.filters, stored.filters) ? body.filters : undefined;
  return { data, filters };
};

/**
 * ENG-7269: the stored filters are the targeting of every survey the segment is connected to, and of every
 * survey on a segment that nests it (only a filter change reaches those), so the write needs `survey.write`
 * on each of them in the workspaces it goes through.
 */
const targetsUnwritableSurveys = async (
  stored: TSegment,
  { filtersChange }: { filtersChange: boolean },
  writer: Parameters<typeof hasUnwritableTargetedSurveys>[1]
): Promise<boolean> => {
  const nestingSurveyIds = filtersChange ? await getSurveyIdsTargetedThroughNesting(stored.id) : [];
  return hasUnwritableTargetedSurveys([...new Set([...stored.surveys, ...nestingSurveyIds])], writer);
};

/** ADR 0035: a 409 naming the current `updatedAt` when the caller's precondition no longer holds. */
const staleSegmentProblem = (
  expectedUpdatedAt: string | undefined,
  stored: TSegment,
  { requestId, instance }: TV3SegmentOperationContext
): Response | null => {
  if (
    expectedUpdatedAt === undefined ||
    new Date(expectedUpdatedAt).getTime() === stored.updatedAt.getTime()
  ) {
    return null;
  }
  const currentUpdatedAt = stored.updatedAt.toISOString();
  return problemConflict(
    requestId,
    `The segment changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the segment and retry.`,
    instance,
    { details: { expectedUpdatedAt, currentUpdatedAt } }
  );
};

/**
 * The update, in a transaction that holds the workspace on the directory and the segment `FOR UPDATE`, and
 * for a filter change the attribute keys it adds (`FOR KEY SHARE`, against a concurrent key delete). The
 * checks before it covered the surveys connected when they ran and, for a filter change, the filters
 * stored then: the write lands only while both still hold (and, when the caller sent it, `updatedAt`).
 * `before` is the segment as read under that lock, the one the write changed, for the audit trail.
 */
const writeGuardedSegmentUpdate = (
  workspaceId: string,
  directoryId: string,
  stored: TSegment,
  data: TSegmentUpdateInput,
  { checkUpdatedAt }: { checkUpdatedAt: boolean }
): Promise<{ before: TSegment; after: TSegment }> =>
  withWorkspaceDirectory(
    workspaceId,
    async (tx) => {
      if (!(await lockSharedSegmentOfDirectory(tx, stored.id, directoryId))) {
        throw new SegmentSurveysChangedError();
      }
      const before = await readStoredSegment(stored.id, directoryId, tx);
      if (!before) throw new SegmentSurveysChangedError();
      if (data.filters) await lockAddedAttributeKeys(tx, data.filters, stored.filters, directoryId);
      const after = await updateSegment(
        stored.id,
        data,
        {
          connectedSurveyIds: stored.surveys,
          ...(data.filters && { expectedFilters: stored.filters }),
          ...(checkUpdatedAt && { expectedUpdatedAt: stored.updatedAt }),
        },
        tx
      );
      return { before, after };
    },
    { expectedDirectoryId: directoryId }
  );

/**
 * `PATCH /api/v3/contact-directories/{contactDirectoryId}/segments/{segmentId}`: change a shared segment's
 * title, description or filters. Audited as `updated`, from the segment as it was to the segment as saved.
 */
export async function patchV3Segment({
  contactDirectoryId,
  segmentId,
  body,
  ...context
}: TV3SegmentOperationContext & TSegmentAddress & { body: TV3PatchSegmentBody }): Promise<Response> {
  const { requestId, instance, authentication, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, segmentId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;
    const directoryId = access.contactDirectoryId;

    const stored = await readStoredSegment(segmentId, directoryId);
    if (!stored) return problemForbidden(requestId, undefined, instance);

    const stale = staleSegmentProblem(body.expectedUpdatedAt, stored, context);
    if (stale) return stale;

    const [{ actor, visibleSurveyWhere }, readableWorkspaceIds] = await Promise.all([
      resolveActor(authentication, access.organizationId),
      readableLinkedWorkspaceIds(authentication, access),
    ]);
    const reader: TReader = { readableWorkspaceIds, directoryId, visibleSurveyWhere };

    const { data, filters } = changedFields(body, stored);
    if (filters === undefined && Object.keys(data).length === 0) {
      const current = await readSegmentForReader(segmentId, reader);
      return current
        ? successResponse(current, { requestId })
        : problemForbidden(requestId, undefined, instance);
    }

    if (filters) {
      const invalidReferences = await referenceProblem(filters, stored.filters, directoryId, context);
      if (invalidReferences) return invalidReferences;
    }

    const writer = { workspaceScope: access.workspaceIds, actor, visibleSurveyWhere };

    if (await targetsUnwritableSurveys(stored, { filtersChange: filters !== undefined }, writer)) {
      return problemForbidden(requestId, TARGETS_UNWRITABLE_SURVEYS_MESSAGE, instance);
    }

    let written: { before: TSegment; after: TSegment };
    try {
      if (filters) {
        data.filters = await prepareEditedSegmentFilters(filters, stored, {
          ...writer,
          segmentId,
          readableWorkspaceScope: readableWorkspaceIds,
        });
      }
      written = await writeGuardedSegmentUpdate(access.workspaceIds[0], directoryId, stored, data, {
        checkUpdatedAt: body.expectedUpdatedAt !== undefined,
      });
    } catch (error) {
      return refusalResponse(error, context);
    }

    recordAudit(auditLog, access.organizationId, segmentId, {
      oldObject: written.before,
      newObject: written.after,
    });
    const resource = await readSegmentForReader(segmentId, reader);
    if (!resource) return problemForbidden(requestId, undefined, instance);
    return successResponse(resource, { requestId });
  } catch (error) {
    return failure(error, "update", context, log);
  }
}

/**
 * `DELETE /api/v3/contact-directories/{contactDirectoryId}/segments/{segmentId}`: delete a shared segment,
 * under the app's rule: one a survey uses, or another segment's filters nest, answers 409
 * `segment_in_use` and stays. Audited as `deleted`, with the segment as it was.
 */
export async function deleteV3Segment({
  contactDirectoryId,
  segmentId,
  ...context
}: TV3SegmentOperationContext & TSegmentAddress): Promise<Response> {
  const { requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, contactDirectoryId, segmentId });

  try {
    const access = await authorize(contactDirectoryId, "write", context);
    if (access instanceof Response) return access;
    const directoryId = access.contactDirectoryId;

    let deleted: TSegment | null;
    try {
      deleted = await withWorkspaceDirectory(
        access.workspaceIds[0],
        async (tx) =>
          // Locked first, so the delete's own guards (no survey links it, no segment nests it) run on a
          // snapshot that sees a survey a concurrent attach connected.
          (await lockSharedSegmentOfDirectory(tx, segmentId, directoryId))
            ? await deleteSegment(segmentId, tx)
            : null,
        { expectedDirectoryId: directoryId }
      );
    } catch (error) {
      if (error instanceof OperationNotAllowedError) {
        log.warn({ statusCode: 409 }, "Segment in use");
        return problemConflict(requestId, error.message, instance, { code: "segment_in_use" });
      }
      return refusalResponse(error, context);
    }
    if (!deleted) return problemForbidden(requestId, undefined, instance);

    recordAudit(auditLog, access.organizationId, segmentId, { oldObject: deleted });
    return noContentResponse({ requestId });
  } catch (error) {
    return failure(error, "delete", context, log);
  }
}
