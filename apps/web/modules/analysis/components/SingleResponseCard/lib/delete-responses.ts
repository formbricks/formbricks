import { chunkIds } from "@/modules/analysis/response-outcome/lib/outcome";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { DELETE_CONCURRENCY, deleteInChunks } from "@/modules/ui/components/data-table/lib/delete-in-chunks";
import { RESPONSES_BATCH_DELETE_SIZE, batchDeleteResponses, deleteResponse } from "./api-client";

export type TDeleteResponsesResult = {
  /** The ids known to be deleted, safe to take off the table. */
  deleted: string[];
  /** Why the run stopped early, if it did. Nothing after the failed request was sent. */
  error?: unknown;
  /**
   * A batch deleted fewer responses than it was sent, or its outcome is unknown (the request timed out,
   * the network dropped, a gateway answered). The server gives a count, not the ids, so that batch's rows
   * are left out of `deleted` and the caller has to reload the list to know which went.
   */
  isShort: boolean;
};

/** Each response through the internal delete, a few at a time: the path `response.write` alone may take. */
const deleteOneByOne = async (
  ids: string[],
  { decrementQuotas }: { decrementQuotas: boolean }
): Promise<{ deleted: string[]; error?: unknown }> =>
  deleteInChunks(ids, (id) => deleteResponse(id, { decrementQuotas }), DELETE_CONCURRENCY);

/** No answer came back, or a gateway's did: the batch may have committed before the reply was lost. */
const isOutcomeUnknown = (error: unknown) =>
  !(error instanceof V3ApiError) || error.status === 0 || error.status >= 500;

const deleteInBatches = async (workspaceId: string, ids: string[]): Promise<TDeleteResponsesResult> => {
  const deleted: string[] = [];
  let isShort = false;
  const batches = chunkIds(ids, RESPONSES_BATCH_DELETE_SIZE);
  // Sequential, so a refusal stops the run at the first batch instead of firing the rest.
  for (const [index, batch] of batches.entries()) {
    try {
      const result = await batchDeleteResponses(workspaceId, batch);
      if (result.deleted === batch.length) deleted.push(...batch);
      else isShort = true;
    } catch (error) {
      // Batch-delete needs `manage` on the workspace. A readWrite team member holds `response.write`
      // only, which the internal delete accepts: the 403 committed nothing, so the rest go one by one.
      if (error instanceof V3ApiError && error.status === 403) {
        const rest = await deleteOneByOne(batches.slice(index).flat(), { decrementQuotas: false });
        return { ...rest, deleted: [...deleted, ...rest.deleted], isShort };
      }
      return { deleted, error, isShort: isShort || isOutcomeUnknown(error) };
    }
  }
  return { deleted, isShort };
};

/**
 * Deletes the selected responses of the table. Without `decrementQuotas` they go through v3 batch-delete,
 * one request per 100. With it, each goes through the internal delete, the only path that also lowers
 * the quota limits: v3 leaves limits alone on purpose (see `deleteScopedResponse` in `app/api/v3/responses/lib/service.ts`).
 * A caller that batch-delete refuses (no `manage` on the workspace) falls back to the internal delete too.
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

  return { ...(await deleteOneByOne(ids, { decrementQuotas: true })), isShort: false };
};
