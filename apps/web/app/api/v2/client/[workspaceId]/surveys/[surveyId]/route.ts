import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { getAppSurveyData } from "@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data";
import { SDK_PAYLOAD_CACHE_CONTROL } from "@/app/api/v1/client/[workspaceId]/environment/lib/cached-state";
import { addLegacyProjectOverwrites } from "@/app/lib/api/api-backwards-compat";
import { responses } from "@/app/lib/api/response";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { cache } from "@/lib/cache";
import { loggableError } from "@/lib/utils/loggable-error";
import { sanitizeUrlForLogging } from "@/lib/utils/logger-helpers";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";

export { OPTIONS } from "@/app/api/v1/client/[workspaceId]/environment/route";

/**
 * One live app survey, which SDK Core fetches when it decides to show it from the Targeting list
 * (ADR 0101). The survey object is the one `/environment` carries for it (plus its kit's CSS, see
 * `getAppSurveyData`), so the shell and the renderer get what they get today. It opens nothing new: `/environment` already serves its newest app surveys
 * in full to anyone with the workspace id.
 */
export const GET = withV1ApiWrapper({
  handler: async ({
    req,
    props,
  }: THandlerParams<{ params: Promise<{ workspaceId: string; surveyId: string }> }>) => {
    const params = await props.params;
    const idParam = ZId.safeParse(params.workspaceId?.trim());
    const surveyId = ZId.safeParse(params.surveyId?.trim());
    if (!idParam.success || !surveyId.success) {
      return { response: responses.badRequestResponse("Invalid ID format", undefined, true) };
    }

    try {
      // Accepts either a workspace id (SDK Core) or a legacy environment id.
      const resolved = await resolveClientApiIds(idParam.data);
      if (!resolved) {
        return { response: responses.notFoundResponse("Workspace", idParam.data, true) };
      }
      const { workspaceId } = resolved;

      // A miss is cached too: a survey closed after SDK Core read its Targeting list is asked for by
      // every visitor it would have shown to, until their list refreshes.
      const survey = await cache.withCacheNullable(
        async () => {
          const built = await getAppSurveyData(workspaceId, surveyId.data);
          return built ? addLegacyProjectOverwrites(built) : null;
        },
        createCacheKey.workspace.appSurvey(workspaceId, surveyId.data),
        60 * 1000
      );
      if (!survey) {
        return { response: responses.notFoundResponse("Survey", surveyId.data, true) };
      }

      return {
        response: responses.successResponse(survey, true, SDK_PAYLOAD_CACHE_CONTROL),
      };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(
        {
          err: loggableError(error),
          url: sanitizeUrlForLogging(req.url),
          workspaceId: idParam.data,
          surveyId: surveyId.data,
        },
        "Error in GET /api/v2/client/[workspaceId]/surveys/[surveyId]"
      );
      return {
        response: responses.internalServerErrorResponse(
          "An error occurred while processing your request.",
          true
        ),
        error,
      };
    }
  },
});
