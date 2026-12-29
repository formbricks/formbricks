import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type { FeedbackRecordBatchDeleteResult, FeedbackRecordData } from "@/modules/hub/types";

/** Client fetchers for the feedback records table and drawer. Every call throws a `V3ApiError` on a refusal. */

const BASE_PATH = "/api/internal/feedback-records";

const recordPath = (recordId: string, workspaceId: string) =>
  buildApiUrl(`${BASE_PATH}/${encodeURIComponent(recordId)}`, { workspaceId });

/** A record and its place in its dataset's taxonomy, when it has one. */
export const getFeedbackRecord = (recordId: string, workspaceId: string) =>
  getApiData<{ record: FeedbackRecordData; taxonomy: NonNullable<FeedbackRecordData["taxonomy"]> | null }>(
    recordPath(recordId, workspaceId)
  );

export const deleteFeedbackRecord = (recordId: string, workspaceId: string) =>
  sendApiRequest<void>(recordPath(recordId, workspaceId), { method: "DELETE" });

/**
 * Delete up to `FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS` records in one request. `datasetIds`, the datasets
 * the ids live in, lets the server call the Hub only for those; omit it when any id's dataset is unknown.
 */
export const deleteFeedbackRecords = (workspaceId: string, ids: string[], datasetIds?: string[]) =>
  sendApiRequest<FeedbackRecordBatchDeleteResult>(buildApiUrl(`${BASE_PATH}/batch-delete`, { workspaceId }), {
    method: "POST",
    body: datasetIds ? { ids, datasetIds } : { ids },
  });

/** Resolve records' `user_id`s to this workspace's contact ids — at most 1000 per call. */
export const lookupFeedbackRecordContacts = (workspaceId: string, userIds: string[]) =>
  sendApiRequest<Record<string, string>>(buildApiUrl(`${BASE_PATH}/contact-lookups`, { workspaceId }), {
    method: "POST",
    isRead: true,
    body: { userIds },
  });
