import "server-only";
import { prisma } from "@formbricks/database";
import { TResponse, TResponseInput } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { updateResponse } from "@/lib/response/service";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
  lockQuotaResponseCompletion,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { recordSurveyInviteCompletion } from "@/modules/survey-invites/lib/link";

/**
 * `surveyId` is the stored response's survey, as the route already loaded it — passed in so the quota
 * definitions are read before the transaction opens. Evaluation still checks it against the updated
 * row and skips on a mismatch.
 */
export const updateResponseWithQuotaEvaluation = async (
  responseId: string,
  surveyId: string,
  responseInput: Partial<TResponseInput>,
  // The full survey the route already loaded, so quota evaluation doesn't read it again (ENG-7972).
  loadedSurvey?: TSurvey
): Promise<TResponse> => {
  const quotaContext = await loadQuotaEvaluationContext(surveyId, loadedSurvey);

  const txResponse = await prisma.$transaction(async (tx) => {
    const wasFinished = await lockQuotaResponseCompletion(tx, surveyId, responseId, responseInput.finished);
    const response = await updateResponse(responseId, responseInput, tx);

    const quotaResult = await evaluateResponseQuotas({
      surveyId: response.surveyId,
      responseId: response.id,
      data: response.data,
      variables: response.variables,
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty language reads as the default
      language: response.language || "default",
      wasFinished,
      responseFinished: response.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response,
      tx,
      quotaContext,
    });
    if (response.finished || quotaResult.shouldEndSurvey) await recordSurveyInviteCompletion(tx, response.id);

    if (quotaResult.shouldEndSurvey && quotaResult.refreshedResponse) {
      return {
        ...quotaResult.refreshedResponse,
        tags: response.tags,
        contact: response.contact,
      };
    }

    return response;
  });

  return txResponse;
};
