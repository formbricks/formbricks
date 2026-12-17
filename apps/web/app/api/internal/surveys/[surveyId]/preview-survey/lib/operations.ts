import "server-only";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { getSurvey } from "@/lib/survey/service";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";

/**
 * `GET /api/internal/surveys/{surveyId}/preview-survey`: the survey in the shape the survey renderer takes
 * (`TJsWorkspaceStateSurvey`), for a caller who can read it. The Pop-up editor mounts it in its preview, in
 * preview mode, so it can be clicked through and saves nothing. The survey's stored custom CSS is left out,
 * as for the survey editor's preview: the Pop-up draws it in its own kit's look. A read with no side effects.
 */
export async function getPreviewSurveyOperation({
  authentication,
  surveyId,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  surveyId: string;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  const access = await requireSurveyActionAccess({
    authentication,
    surveyId,
    action: "survey.read",
    requestId,
    instance,
  });
  if (access instanceof Response) return access;

  const survey = await getSurvey(surveyId);
  // Deleted since the check: the wrapper's uniform 403.
  if (!survey) throw new ResourceNotFoundError("Survey", surveyId);
  return successResponse(resolveStorageUrlsInObject(toJsWorkspaceStateSurvey(survey)), { requestId });
}
