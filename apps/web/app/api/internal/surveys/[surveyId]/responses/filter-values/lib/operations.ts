import "server-only";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { authorizeSurveyResponseAccess } from "@/app/api/internal/response-filter-options/lib/access";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemUnprocessableContent, successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getResponseFilterValues, resolveFilterValueProperty } from "@/lib/response/filter-values";
import { getOrganizationBilling } from "@/modules/survey/lib/survey";
import type { TResponseFilterValuesResource } from "../serializers";

/**
 * `GET /api/internal/surveys/{surveyId}/responses/filter-values`: the values one filter property lists, one search at a time.
 * `survey.response_read` on the survey, checked as the filter options route checks it. A property the survey lists
 * no seen values for (a fixed list, a number or date field, a field it does not declare) answers 422.
 */
export async function getResponseFilterValuesOperation({
  authentication,
  surveyId,
  query,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  surveyId: string;
  query: { property: string; search: string; limit: number };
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

  const property = resolveFilterValueProperty(scope.survey, query.property);
  if (!property) {
    return problemUnprocessableContent(requestId, "The survey lists no values for this filter property.", {
      instance,
      invalid_params: [{ name: "property", reason: "Not a property with a list of seen values" }],
    });
  }

  try {
    // An organization without billing is refused here as the filter options route refuses it.
    const organizationBilling = await getOrganizationBilling(scope.organizationId);
    if (!organizationBilling) throw new ResourceNotFoundError("Organization", scope.organizationId);

    const page = await getResponseFilterValues(scope.survey.id, property, {
      search: query.search,
      limit: query.limit,
    });
    const resource: TResponseFilterValuesResource = { values: page.values, hasMore: page.hasMore };
    return successResponse(resource, { requestId, cache: "private, no-store" });
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId }),
      requestId,
      instance,
      operation: "survey-responses.filter-values.get",
    });
  }
}
