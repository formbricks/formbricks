import "server-only";
import type { GetTaxonomyWeeklyAdditionsV3QueryZodType } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { successResponse } from "@/app/api/v3/lib/response";
import { getTaxonomyWeeklyAdditions } from "@/modules/hub/topic-weekly";
import { requireTopicDirectoryAccess } from "./access";
import type { TTopicDirectoryParams } from "./topic-operations";

export async function getV3TaxonomyWeeklyAdditions(
  params: TTopicDirectoryParams & GetTaxonomyWeeklyAdditionsV3QueryZodType
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess(params);
    if (!access.ok) return access.response;
    const result = await getTaxonomyWeeklyAdditions(access.tenantId, params, params.requestId);
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.weekly.read",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}
