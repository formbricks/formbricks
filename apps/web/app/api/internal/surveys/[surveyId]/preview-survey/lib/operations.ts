import "server-only";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { requireSurveyActionAccess } from "@/app/api/internal/lib/survey-access";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { getSurvey } from "@/lib/survey/service";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";

/**
 * What a preview never needs and the editor must not get through it: who owns or made the survey, its
 * access settings and PIN, its head scripts, follow-ups, slug, metadata, targeting and triggers.
 */
const NOT_FOR_PREVIEW = [
  "createdBy",
  "ownerId",
  "visibility",
  "visibilityVersion",
  "visibilityProjectedVersion",
  "visibilityChangedAt",
  "visibilityChangedById",
  "pin",
  "singleUse",
  "customHeadScripts",
  "customHeadScriptsMode",
  "followUps",
  "slug",
  "metadata",
  "segment",
  "triggers",
] as const;

const toPreviewSurvey = (survey: TSurvey, resolvedStyling: unknown): Record<string, unknown> => {
  const shaped: Record<string, unknown> = { ...toJsWorkspaceStateSurvey(survey), resolvedStyling };
  for (const key of NOT_FOR_PREVIEW) delete shaped[key];
  return shaped;
};

/**
 * `GET /api/internal/surveys/{surveyId}/preview-survey`: the survey in the shape the survey renderer takes
 * (`TJsWorkspaceStateSurvey`) without what a preview never needs, for a caller who can read it. The Pop-up editor mounts it in its preview, in
 * preview mode, so it can be clicked through and saves nothing. The survey's stored custom CSS is left out,
 * as for the survey editor's preview: the Pop-up draws it in its own kit's look. It carries the survey's
 * `resolvedStyling`, from its own kit, as the website's survey list does (`app-survey-data.ts`): what the
 * survey keeps inside a Pop-up, whether its progress bar shows, then matches the site. A read with no side
 * effects.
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
  const kit = await getSurveyBrandKitLook(surveyId);
  const { styling } = resolveSurveyLook({
    kit: { styling: kit.styling ?? {} },
    survey: { styling: survey.styling },
  });
  return successResponse(resolveStorageUrlsInObject(toPreviewSurvey(survey, styling)), { requestId });
}
