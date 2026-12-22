import type { TSurveyCopyResource } from "@/app/api/internal/surveys/[surveyId]/copies/serializers";
import { sendApiRequest } from "@/modules/api/lib/internal-api-client";

/**
 * The survey list's writes to `/api/internal/surveys/{surveyId}/…`, shared with the summary page. Each throws
 * a `V3ApiError` on a refusal, with the server's reason (a survey limit, custom head scripts the caller may
 * not carry over) as its message where there is one.
 */

const surveyPath = (surveyId: string, resource: string) =>
  `/api/internal/surveys/${encodeURIComponent(surveyId)}/${resource}`;

/** Copy a survey into a workspace of its organization; its own workspace duplicates it. */
export const copySurvey = ({
  surveyId,
  targetWorkspaceId,
}: {
  surveyId: string;
  targetWorkspaceId: string;
}) =>
  sendApiRequest<TSurveyCopyResource>(surveyPath(surveyId, "copies"), {
    method: "POST",
    body: { targetWorkspaceId },
  });
