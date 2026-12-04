import "server-only";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";

/**
 * `GET /api/internal/surveys/{surveyId}/brand-kit`: the look (theme and logo) of the brand kit the survey
 * uses (ADR-0065), for a caller who can read the survey. The creative editor reads it for the Destination
 * survey a creative opens, whose kit gives the creative its style defaults (ENG-7665). A read with no side
 * effects; the kit's CSS stays on the server.
 */
export async function getSurveyBrandKitOperation({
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

  // Throws `ResourceNotFoundError` for a survey deleted since the check: the wrapper's uniform 403.
  return successResponse(await getSurveyBrandKitLook(surveyId), { requestId });
}
