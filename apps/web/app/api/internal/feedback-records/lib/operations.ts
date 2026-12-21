import "server-only";
import type { TWorkspaceRequestContext } from "@/app/api/internal/lib/types";
import { getV3SessionUserId } from "@/app/api/v3/lib/auth";
import { requireUnifyFeedbackWorkspaceAccess } from "@/app/api/v3/lib/feedback-access";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import {
  noContentResponse,
  problemBadGateway,
  problemForbidden,
  problemUnauthorized,
  successResponse,
} from "@/app/api/v3/lib/response";
import { mapWithConcurrency } from "@/lib/utils/map-with-concurrency";
import {
  assertFeedbackDirectoryAssignmentAccess,
  assertRecordBelongsToWorkspace,
  ensureDeleteAccess,
  ensureReadAccess,
  getAuthorizedWorkspaceFeedbackDirectories,
  getWorkspaceDirectoryIds,
} from "@/modules/ee/unify-feedback/lib/access";
import { getContactIdsByUserIds } from "@/modules/ee/unify-feedback/lib/contacts";
import {
  batchDeleteFeedbackRecords,
  deleteFeedbackRecord,
  retrieveFeedbackRecord,
} from "@/modules/hub/service";
import type { HubError } from "@/modules/hub/utils";

/**
 * Feedback records live in the Hub, one tenant per dataset. They are reached through a workspace: a
 * record is visible from a workspace only when its dataset is assigned there, which is also the
 * cross-organization boundary — a dataset belongs to exactly one organization.
 */

/** At most this many dataset Hub calls are in flight for one batch request. */
const BATCH_DELETE_DATASET_CONCURRENCY = 4;

/** The session's user, or the 401 a session-only route answers without one. */
const requireSessionUser = ({
  authentication,
  requestId,
  instance,
}: TWorkspaceRequestContext): { userId: string } | Response => {
  const userId = getV3SessionUserId(authentication);
  return userId ? { userId } : problemUnauthorized(requestId, "Session required", instance);
};

/**
 * The record, once it is known to be reachable from the workspace and its dataset assignment is
 * readable. A record outside the workspace answers 403 like one the Hub doesn't know, so ids can't be
 * walked. Any other Hub answer goes through the shared mapping: a malformed id is the caller's 400, a Hub
 * that could not answer (or refused our credentials) a 502 or 503 — never a claim about the record. The
 * Hub's own text is never relayed beyond what that mapping allows.
 */
async function getReachableRecord(context: TWorkspaceRequestContext, userId: string, recordId: string) {
  const { workspaceId, requestId, instance } = context;
  const [workspaceDatasetIds, recordResult] = await Promise.all([
    getWorkspaceDirectoryIds(workspaceId),
    retrieveFeedbackRecord(recordId),
  ]);
  if (recordResult.error && recordResult.error.status !== 404) {
    return hubErrorToProblemResponse(recordResult.error, requestId, instance ?? "", {
      badGatewayDetail: "The feedback records could not be loaded.",
    });
  }
  if (!recordResult.data || recordResult.error) return problemForbidden(requestId, undefined, instance);

  assertRecordBelongsToWorkspace(workspaceDatasetIds, recordResult.data.tenant_id, recordId);
  await assertFeedbackDirectoryAssignmentAccess(userId, recordResult.data.tenant_id, workspaceId);
  return recordResult.data;
}

/** `GET /api/internal/feedback-records/{recordId}?workspaceId=`: a record and its taxonomy placement. */
export async function getFeedbackRecordOperation({
  recordId,
  ...context
}: TWorkspaceRequestContext & { recordId: string }): Promise<Response> {
  const { workspaceId, requestId } = context;
  const session = requireSessionUser(context);
  if (session instanceof Response) return session;
  const { userId } = session;
  await ensureReadAccess(userId, workspaceId);

  const record = await getReachableRecord(context, userId, recordId);
  if (record instanceof Response) return record;

  // Classification is supplementary: an older Hub or a failed lookup returns no assignment, without
  // hiding the authorized record.
  return successResponse({ record, taxonomy: record.taxonomy ?? null }, { requestId });
}

/**
 * `DELETE /api/internal/feedback-records/{recordId}?workspaceId=`: delete a record. Organization owners
 * and managers only (ENG-1770): a record carries no workspace of its own.
 */
export async function deleteFeedbackRecordOperation({
  recordId,
  ...context
}: TWorkspaceRequestContext & { recordId: string }): Promise<Response> {
  const { workspaceId, requestId, instance, auditLog } = context;
  // Set before the access check so a refused or failed attempt is still attributable.
  if (auditLog) auditLog.targetId = recordId;
  const session = requireSessionUser(context);
  if (session instanceof Response) return session;
  const { userId } = session;

  const organizationId = await ensureDeleteAccess(userId, workspaceId);
  if (auditLog) auditLog.organizationId = organizationId;

  const record = await getReachableRecord(context, userId, recordId);
  if (record instanceof Response) return record;

  const deleted = await deleteFeedbackRecord(recordId);
  if (deleted.error) {
    // The record was just proven reachable from this workspace, so a 404 here (deleted meanwhile) leaks
    // nothing and is answered as one.
    return hubErrorToProblemResponse(deleted.error, requestId, instance ?? "", {
      badGatewayDetail: "The feedback records could not be deleted.",
      notFound: { resourceType: "Feedback record", resourceId: recordId },
    });
  }
  if (!deleted.data) {
    return problemBadGateway(requestId, "The feedback records could not be deleted.", instance);
  }

  // Identify what was deleted without copying it: the value_* fields are end-user feedback, which has
  // no business being duplicated into the audit trail.
  if (auditLog) {
    auditLog.oldObject = {
      id: record.id,
      tenant_id: record.tenant_id,
      submission_id: record.submission_id,
      source_type: record.source_type,
      source_id: record.source_id,
      field_id: record.field_id,
      field_type: record.field_type,
      collected_at: record.collected_at,
    };
  }
  return noContentResponse({ requestId });
}

/**
 * `POST /api/internal/feedback-records/batch-delete?workspaceId=`: delete up to 100 records from the
 * workspace's authorized datasets in one request. Organization owners and managers only (ENG-1770):
 * a record carries no workspace of its own.
 *
 * A batch has no single record to prove reachable first, so authorization is enforced on the
 * workspace's datasets instead: each active dataset assigned to the workspace is checked once and
 * passed to the Hub as the tenant scope. Ids outside those datasets therefore match nothing, are
 * never deleted, and come back in notDeletedIds. Each dataset is one Hub call, normally one in total.
 */
export async function batchDeleteFeedbackRecordsOperation({
  ids,
  ...context
}: TWorkspaceRequestContext & { ids: string[] }): Promise<Response> {
  const { workspaceId, requestId, instance, auditLog } = context;
  // Set before the access check so a refused or failed attempt is still attributable.
  if (auditLog) auditLog.oldObject = { workspaceId, requestedIds: ids };
  const session = requireSessionUser(context);
  if (session instanceof Response) return session;
  const { userId } = session;

  const organizationId = await ensureDeleteAccess(userId, workspaceId);
  if (auditLog) auditLog.organizationId = organizationId;

  const directories = await getAuthorizedWorkspaceFeedbackDirectories(userId, workspaceId);
  const results = await mapWithConcurrency(directories, BATCH_DELETE_DATASET_CONCURRENCY, (directory) =>
    batchDeleteFeedbackRecords(directory.id, ids)
  );

  const deletedSet = new Set<string>();
  const deletedIdsByDataset: Record<string, string[]> = {};
  const failedDatasetIds: string[] = [];
  let failedError: HubError | null = null;

  for (const [index, result] of results.entries()) {
    const datasetId = directories[index].id;
    if (result.error || !result.data) {
      failedDatasetIds.push(datasetId);
      failedError ??= result.error;
      continue;
    }
    if (result.data.deletedIds.length === 0) continue;

    deletedIdsByDataset[datasetId] = result.data.deletedIds;
    result.data.deletedIds.forEach((id) => deletedSet.add(id));
  }
  const hasFailure = failedDatasetIds.length > 0;

  if (hasFailure && deletedSet.size === 0) {
    return hubErrorToProblemResponse(failedError, requestId, instance ?? "", {
      badGatewayDetail: "The feedback records could not be deleted.",
    });
  }

  const deletedIds = ids.filter((id) => deletedSet.has(id));
  const notDeletedIds = ids.filter((id) => !deletedSet.has(id));

  if (auditLog) {
    // Identity only: the audit trail records which records were removed from which dataset, never
    // their feedback text.
    auditLog.oldObject = {
      workspaceId,
      requestedIds: ids,
      deletedIdsByDataset,
      ...(hasFailure ? { failedDatasetIds } : {}),
    };
  }

  return successResponse(
    {
      deletedCount: deletedIds.length,
      deletedIds,
      notDeletedIds,
    },
    { requestId }
  );
}

/**
 * `POST /api/internal/feedback-records/contact-lookups?workspaceId=`: resolve a page of records'
 * `user_id`s to this workspace's contact ids, for the contact links in the table. A read; POST because a
 * page of ids does not fit a URL.
 */
export async function lookupFeedbackRecordContactsOperation({
  userIds,
  ...context
}: TWorkspaceRequestContext & { userIds: string[] }): Promise<Response> {
  const { authentication, workspaceId, requestId, instance } = context;
  const session = requireSessionUser(context);
  if (session instanceof Response) return session;

  // Read access to the workspace, then the Unify licence (ENG-3683), as the feedback-source routes do.
  const access = await requireUnifyFeedbackWorkspaceAccess(
    authentication,
    workspaceId,
    "read",
    requestId,
    instance
  );
  if (access instanceof Response) return access;
  return successResponse(await getContactIdsByUserIds(workspaceId, userIds), { requestId });
}
