import { deleteFeedbackRecords } from "./api-client";
import { FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS } from "./limits";

export type TBulkFeedbackRecordDeleteResult = {
  deletedIds: string[];
  failedIds: string[];
  /** The first failed batch's thrown error, or null when every batch request succeeded. */
  error: unknown;
};

/** The distinct datasets of a batch's ids, or undefined when any id's dataset is unknown. */
const getChunkDatasetIds = (
  chunk: readonly string[],
  datasetIdOf: (id: string) => string | undefined
): string[] | undefined => {
  const datasetIds = new Set<string>();
  for (const id of chunk) {
    const datasetId = datasetIdOf(id);
    if (!datasetId) return undefined;
    datasetIds.add(datasetId);
  }
  return [...datasetIds];
};

/**
 * Deletes selected records in batches of the API's cap, in selection order. The server canonicalizes
 * UUIDs, so ids are compared lowercase and mapped back to the caller's selected ids. A failed batch
 * ends the loop and is returned as `error`: auth, rate-limit and upstream failures would reject the
 * later batches too. Earlier confirmed deletions still count as deleted, and every remaining id stays
 * in `failedIds` so only undeleted rows remain selected.
 *
 * `datasetIdOf` maps a selected id to the dataset it was listed from. When every id in a batch has one,
 * the batch names its datasets so the server calls the Hub once per dataset touched; otherwise the batch
 * omits them and the server tries every dataset of the workspace.
 */
export const deleteFeedbackRecordsInBatches = async (
  workspaceId: string,
  ids: readonly string[],
  datasetIdOf: (id: string) => string | undefined = () => undefined
): Promise<TBulkFeedbackRecordDeleteResult> => {
  const normalizedIds = ids.map((id) => id.toLowerCase());
  const deleted = new Set<string>();
  let error: unknown = null;

  for (let index = 0; index < normalizedIds.length; index += FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS) {
    const chunk = normalizedIds.slice(index, index + FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS);
    const datasetIds = getChunkDatasetIds(
      ids.slice(index, index + FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS),
      datasetIdOf
    );
    try {
      const result = await deleteFeedbackRecords(workspaceId, chunk, datasetIds);
      result.deletedIds.forEach((id) => deleted.add(id.toLowerCase()));
    } catch (error_) {
      error = error_;
      break;
    }
  }

  return {
    deletedIds: ids.filter((_, index) => deleted.has(normalizedIds[index])),
    failedIds: ids.filter((_, index) => !deleted.has(normalizedIds[index])),
    error,
  };
};
