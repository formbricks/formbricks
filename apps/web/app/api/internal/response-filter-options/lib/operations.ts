import "server-only";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { authorizeSurveyResponseAccess } from "@/app/api/internal/lib/survey-response-access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getResponseContactAttributeKeys } from "@/lib/response/filter-values";
import { getTagsByWorkspaceId } from "@/lib/tag/service";
import { getSurveyDistributionOptions } from "@/modules/distributions/lib/response-distribution";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import { serializeResponseFilterOptions } from "../serializers";

/**
 * `GET /api/internal/response-filter-options?surveyId=`: what the survey's Responses / Summary filter can
 * offer: tags, quotas, distributions and the contact attribute keys the survey's responses hold. The page
 * asks only once the filter is opened. A property's values are read when that property is opened
 * (`/api/internal/surveys/{surveyId}/responses/filter-values`). `survey.response_read` on the survey, as the server action it replaces checked.
 */
export async function getResponseFilterOptionsOperation({
  authentication,
  surveyId,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  surveyId: string;
  requestId: string;
  instance: string;
}): Promise<Response> {
  const scope = await authorizeSurveyResponseAccess({
    authentication,
    surveyId,
    requestId,
    instance,
  });
  if (scope instanceof Response) return scope;

  try {
    const organizationBilling = await getOrganizationBilling(scope.organizationId);
    if (!organizationBilling) throw new ResourceNotFoundError("Organization", scope.organizationId);

    const isQuotasAllowed = await getIsQuotasEnabled(scope.organizationId);
    const [tags, attributeKeys, quotas, distributions] = await Promise.all([
      getTagsByWorkspaceId(scope.workspaceId),
      getResponseContactAttributeKeys(scope.survey.id),
      isQuotasAllowed ? getQuotas(surveyId) : [],
      getSurveyDistributionOptions(surveyId),
    ]);

    return successResponse(
      serializeResponseFilterOptions({
        tags,
        attributeKeys,
        quotas,
        distributions,
      }),
      { requestId, cache: "private, no-store" }
    );
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId }),
      requestId,
      instance,
      operation: "response-filter-options.get",
    });
  }
}
