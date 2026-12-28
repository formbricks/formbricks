import type { TSurvey } from "@formbricks/types/surveys/types";
import { getDistributionsPath } from "@/modules/distributions/lib/paths";

/**
 * Where the editor goes once a survey is published; `?success=true` shows the celebration there. A link
 * survey lands on its Distributions tab, where its Survey link is ready to copy.
 */
export const getPublishedSurveyPath = ({
  workspaceId,
  surveyId,
  type,
}: {
  workspaceId: string;
  surveyId: string;
  type: TSurvey["type"];
}): string =>
  type === "link"
    ? `${getDistributionsPath(workspaceId, surveyId)}?success=true`
    : `/workspaces/${workspaceId}/surveys/${surveyId}/summary?success=true`;
