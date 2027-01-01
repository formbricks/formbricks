import { endWebsiteContinueKey } from "@/modules/finish-later/lib/continue-key";
import { createContinueKeyRoute } from "../survey-continuations/lib/continue-key-route";
import { ZSurveyRestartBody } from "../survey-continuations/schemas";

export { OPTIONS } from "@/app/api/v1/client/[workspaceId]/environment/route";

/**
 * `POST /api/v2/client/{workspaceId}/survey-restarts`: Restart on a Website & App survey ends the key this
 * browser or app holds. The response keeps its answers and stays a partial one (ADR 0122). The answer is the
 * same for a wrong key, and a repeated call does no harm.
 */
export const POST = createContinueKeyRoute(
  "survey-restarts",
  ZSurveyRestartBody,
  async (workspaceId, { surveyId, key }) => {
    await endWebsiteContinueKey(key, { surveyId, workspaceId });
    return {};
  }
);
