import "server-only";
import type { TResponseWithQuotaFull } from "@formbricks/types/quota";
import { responses } from "@/app/lib/api/response";
import { sendToPipeline } from "@/app/lib/pipelines";
import { createQuotaFullObject } from "@/modules/ee/quotas/lib/helpers";

/**
 * What a client update answers once its write committed: the pipeline's `responseUpdated`, and
 * `responseFinished` when this update finished the response, then the response's ID and a quota it filled.
 * The update ran on a locked, unfinished row, so `finished` here is this request's own transition: the
 * finish event fires once per response, never again for a later write. Shared by the update call and by a
 * create that continues a survey invite's response.
 */
export const answerClientResponseUpdate = async ({
  workspaceId,
  surveyId,
  updated,
}: {
  workspaceId: string;
  surveyId: string;
  updated: TResponseWithQuotaFull;
}): Promise<Response> => {
  const { quotaFull, ...response } = updated;
  await sendToPipeline({ event: "responseUpdated", workspaceId, surveyId, response });
  if (response.finished) {
    await sendToPipeline({ event: "responseFinished", workspaceId, surveyId, response });
  }
  return responses.successResponse({ id: response.id, ...createQuotaFullObject(quotaFull) }, true);
};
