import { deleteFeedbackRecords } from "./api-client";
import { FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS } from "./limits";

export type TBulkFeedbackRecordDeleteResult = {
  deletedIds: string[];
  failedIds: string[];
};

/**
 * Deletes selected records in batches of the API's cap, in selection order. A failed batch leaves
 * its ids in `failedIds` without stopping later batches, so the caller can report partial success
 * and keep only the undeleted rows selected. Only ids the server confirms as deleted are returned.
 */
export const deleteFeedbackRecordsInBatches = async (
  workspaceId: string,
  ids: readonly string[]
): Promise<TBulkFeedbackRecordDeleteResult> => {
  const deleted = new Set<string>();

  for (let index = 0; index < ids.length; index += FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS) {
    const chunk = ids.slice(index, index + FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS);
    try {
      const result = await deleteFeedbackRecords(workspaceId, chunk);
      result.deletedIds.forEach((id) => deleted.add(id));
    } catch {
      // A refused or failed batch deletes none of its ids; continue with the remaining batches.
    }
  }

  return {
    deletedIds: ids.filter((id) => deleted.has(id)),
    failedIds: ids.filter((id) => !deleted.has(id)),
  };
};
