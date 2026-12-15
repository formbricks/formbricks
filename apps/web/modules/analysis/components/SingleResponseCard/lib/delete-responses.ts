import { chunkIds } from "@/modules/analysis/response-outcome/lib/outcome";
import { deleteInChunks } from "@/modules/ui/components/data-table/lib/delete-in-chunks";
import { RESPONSES_BATCH_DELETE_SIZE, batchDeleteResponses, deleteResponse } from "./api-client";

/** Per-response deletes in flight at once: enough to be quick, few enough to stay inside the write budget. */
const SINGLE_DELETE_CONCURRENCY = 5;

export type TDeleteResponsesResult = {
  /** The ids known to be deleted, safe to take off the table. */
  deleted: string[];
  /** Why the run stopped early, if it did. Nothing after the failed request was sent. */
  error?: unknown;
  /**
   * A batch deleted fewer responses than it was sent. The server gives a count, not the ids, so that
   * batch's rows are left out of `deleted` and the caller has to reload the list to know which went.
   */
  isShort: boolean;
};

const deleteInBatches = async (workspaceId: string, ids: string[]): Promise<TDeleteResponsesResult> => {
  const deleted: string[] = [];
  let isShort = false;
  // Sequential, so a refusal stops the run at the first batch instead of firing the rest.
  for (const batch of chunkIds(ids, RESPONSES_BATCH_DELETE_SIZE)) {
    try {
      const result = await batchDeleteResponses(workspaceId, batch);
      if (result.deleted === batch.length) deleted.push(...batch);
      else isShort = true;
    } catch (error) {
      return { deleted, error, isShort };
    }
  }
  return { deleted, isShort };
};

/**
 * Deletes the selected responses of the table. Without `decrementQuotas` they go through v3 batch-delete,
 * one request per 100. With it, each goes through the internal delete, the only path that also lowers
 * the quota limits: v3 leaves limits alone on purpose (see `deleteScopedResponse` in `app/api/v3/responses/lib/service.ts`).
 */
export const deleteResponses = async ({
  workspaceId,
  ids,
  decrementQuotas,
}: {
  workspaceId: string;
  ids: string[];
  decrementQuotas: boolean;
}): Promise<TDeleteResponsesResult> => {
  if (!decrementQuotas) return deleteInBatches(workspaceId, ids);

  const result = await deleteInChunks(
    ids,
    (id) => deleteResponse(id, { decrementQuotas: true }),
    SINGLE_DELETE_CONCURRENCY
  );
  return { ...result, isShort: false };
};
