import type { TSurveyResponsesInProgressCheckResource } from "@/app/api/internal/surveys/[surveyId]/responses/serializers";
import { chunkIds } from "@/modules/analysis/response-outcome/lib/outcome";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { IN_PROGRESS_CHECK_MAX_RESPONSES } from "./limits";

export const finishLaterKeys = {
  all: ["finish-later"] as const,
  inProgressCheck: (surveyId: string, responseIds: string[]) =>
    [...finishLaterKeys.all, "in-progress-check", surveyId, responseIds] as const,
};

/** Whether at least one of the survey's given responses is in progress. */
export const checkResponsesInProgress = async (
  surveyId: string,
  responseIds: string[],
  { signal }: { signal?: AbortSignal } = {}
): Promise<boolean> => {
  for (const batch of chunkIds(responseIds, IN_PROGRESS_CHECK_MAX_RESPONSES)) {
    const { hasResponseInProgress } = await sendApiRequest<TSurveyResponsesInProgressCheckResource>(
      `/api/internal/surveys/${encodeURIComponent(surveyId)}/responses/in-progress-checks`,
      { method: "POST", body: { responseIds: batch }, signal }
    );
    if (hasResponseInProgress) return true;
  }
  return false;
};
