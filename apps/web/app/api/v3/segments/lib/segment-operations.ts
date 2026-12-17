import "server-only";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TSegment, TSegmentUpdateInput } from "@formbricks/types/segment";
import {
  createdResponse,
  noContentResponse,
  problemConflict,
  problemForbidden,
  successResponse,
} from "@/app/api/v3/lib/response";
import { withWorkspaceDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import {
  checkForRecursiveSegmentFilter,
  lockSegmentNestingInDirectory,
} from "@/modules/ee/contacts/segments/lib/helper";
import { SegmentSurveysChangedError } from "@/modules/ee/contacts/segments/lib/segment-errors";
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
  lockSegmentsNestingSegment,
  lockSharedSegmentOfDirectory,
  updateSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import {
  SegmentTargetsUnwritableSurveysError,
  type TReader,
  type TV3SegmentOperationContext,
  asContendedOnDeadlock,
  authorize,
  failure,
  lockAddedFilterReferences,
  readSegmentForReader,
  readStoredSegment,
  readableLinkedWorkspaceIds,
  recordAudit,
  referenceProblem,
  refusalResponse,
  resolveActor,
} from "./segment-operation-shared";
import type { TV3CreateSegmentBody, TV3PatchSegmentBody } from "./write-schemas";

/**
 * The v3 single-segment operations (ENG-7746): read, create, update and delete a shared segment of a
 * contact directory (ADR 0096). The REST routes and the MCP tools both call them, so every outcome is a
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
 * a survey a concurrent attach connected. What the operations share is `segment-operation-shared.ts`.
 */

type TSegmentAddress = { contactDirectoryId: string; segmentId: string };

type TSegmentWriter = Parameters<typeof hasUnwritableTargetedSurveys>[1];

const segmentPath = (directoryId: string, segmentId: string) =>
  `/api/v3/contact-directories/${directoryId}/segments/${segmentId}`;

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
        directoryId,
      });
      created = await withWorkspaceDirectory(
        access.workspaceIds[0],
        async (tx) => {
          await lockAddedFilterReferences(tx, body.filters, [], directoryId);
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
 * on each of them in the workspaces it goes through. `client` is the write's transaction for the re-check
 * under its locks (`writeGuardedSegmentUpdate`).
 */
const targetsUnwritableSurveys = async (
  stored: TSegment,
  { filtersChange }: { filtersChange: boolean },
  writer: TSegmentWriter,
  client?: Prisma.TransactionClient
): Promise<boolean> => {
  const nestingSurveyIds = filtersChange ? await getSurveyIdsTargetedThroughNesting(stored.id, client) : [];
  const targeted = [...new Set([...stored.surveys, ...nestingSurveyIds])];
  // ENG-7797: under the write's locks the survey lookups read through its transaction too.
  return client
    ? hasUnwritableTargetedSurveys(targeted, writer, client)
    : hasUnwritableTargetedSurveys(targeted, writer);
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
 * The update, in a transaction that holds the workspace on the directory and the segment `FOR UPDATE`. The
 * checks before it covered the surveys connected when they ran and, for a filter change, the filters
 * stored then: the write lands only while both still hold (and, when the caller sent it, `updatedAt`).
 *
 * A filter that nests a segment first takes the directory's nesting lock (`lockSegmentNestingInDirectory`),
 * so its recursion re-check sees every nesting edit committed before it.
 * A filter change also locks, in this order, the segments that directly nest this one (`FOR UPDATE`, which
 * also waits for an app, v1 or v2 survey save attaching one through `Survey.segmentId`) and re-checks every
 * survey it targets through nesting under that lock, so a survey the caller can't write attached to a
 * parent meanwhile refuses the write as the pre-check would (403); then the
 * attribute keys and nested segments the filters add (`FOR KEY SHARE`, against a concurrent delete). A
 * deadlock with a write locking the same segments the other way round is a 409.
 * `before` is the segment as read under that lock, the one the write changed, for the audit trail.
 */
const writeGuardedSegmentUpdate = (
  workspaceId: string,
  directoryId: string,
  stored: TSegment,
  data: TSegmentUpdateInput,
  { checkUpdatedAt, writer }: { checkUpdatedAt: boolean; writer: TSegmentWriter }
): Promise<{ before: TSegment; after: TSegment }> =>
  withWorkspaceDirectory(
    workspaceId,
    async (tx) => {
      // Before any segment row lock: edits closing a cycle of three or more segments share no row.
      if (data.filters) await lockSegmentNestingInDirectory(tx, directoryId, data.filters);
      if (!(await lockSharedSegmentOfDirectory(tx, stored.id, directoryId))) {
        throw new SegmentSurveysChangedError();
      }
      const before = await readStoredSegment(stored.id, directoryId, tx);
      if (!before) throw new SegmentSurveysChangedError();
      if (data.filters) {
        await asContendedOnDeadlock(() => lockSegmentsNestingSegment(tx, stored.id, directoryId));
        if (await targetsUnwritableSurveys(stored, { filtersChange: true }, writer, tx)) {
          throw new SegmentTargetsUnwritableSurveysError();
        }
        await lockAddedFilterReferences(tx, data.filters, stored.filters, directoryId);
        // Again under the locks: an edit of a nested segment that committed after the pre-check, while
        // this write waited, could close a cycle the pre-check could not see.
        await checkForRecursiveSegmentFilter(data.filters, stored.id, workspaceId, tx);
      }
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
          directoryId,
        });
      }
      written = await writeGuardedSegmentUpdate(access.workspaceIds[0], directoryId, stored, data, {
        checkUpdatedAt: body.expectedUpdatedAt !== undefined,
        writer,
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
