import { deleteFeedbackRecords } from "./api-client";
import { FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS } from "./limits";

export type TBulkFeedbackRecordDeleteResult = {
  deletedIds: string[];
  failedIds: string[];
  /** The first failed batch's thrown error, or null when every batch request succeeded. */
  error: unknown;
};

/**
 * Deletes selected records in batches of the API's cap, in selection order. The server canonicalizes
 * UUIDs, so ids are compared lowercase and mapped back to the caller's selected ids. A failed batch
 * ends the loop and is returned as `error`: auth, rate-limit and upstream failures would reject the
 * later batches too. Earlier confirmed deletions still count as deleted, and every remaining id stays
 * in `failedIds` so only undeleted rows remain selected.
 */
export const deleteFeedbackRecordsInBatches = async (
  workspaceId: string,
  ids: readonly string[]
): Promise<TBulkFeedbackRecordDeleteResult> => {
  const normalizedIds = ids.map((id) => id.toLowerCase());
  const deleted = new Set<string>();
  let error: unknown = null;

  for (let index = 0; index < normalizedIds.length; index += FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS) {
    const chunk = normalizedIds.slice(index, index + FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS);
    try {
      const result = await deleteFeedbackRecords(workspaceId, chunk);
      result.deletedIds.forEach((id) => deleted.add(id.toLowerCase()));
    } catch (caught) {
      error = caught;
      break;
    }
  }

  return {
    deletedIds: ids.filter((_, index) => deleted.has(normalizedIds[index])),
    failedIds: ids.filter((_, index) => !deleted.has(normalizedIds[index])),
    error,
  };
};
