import "server-only";
import type { UpdateTaxonomyAutomationRequestZodType } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { successResponse } from "@/app/api/v3/lib/response";
import { requireTopicOrganizationAI } from "@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai";
import { taxonomyAutomation } from "@/modules/hub/topic-automation";
import { requireTopicDirectoryAccess } from "./access";
import type { TTopicDirectoryParams } from "./topic-operations";

export async function getV3TaxonomyAutomation(params: TTopicDirectoryParams): Promise<Response> {
  return runAutomation(params);
}

export async function updateV3TaxonomyAutomation(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: UpdateTaxonomyAutomationRequestZodType;
  }
): Promise<Response> {
  return runAutomation({ ...params, ...params.body }, params.body);
}

const runAutomation = async (
  params: TTopicDirectoryParams,
  change?: Pick<UpdateTaxonomyAutomationRequestZodType, "enabled" | "expectedUpdatedAt">
): Promise<Response> => {
  try {
    const access = await requireTopicDirectoryAccess(params, change === undefined ? "read" : "manage");
    if (!access.ok) return access.response;
    if (change?.enabled) {
      const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
      if (aiRefusal) return aiRefusal;
    }

    if (change !== undefined && params.auditLog) {
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.targetId = access.tenantId;
      params.auditLog.newObject = { datasetId: access.tenantId, enabled: change.enabled };
    }
    const result = await taxonomyAutomation(access.tenantId, params.requestId, change);
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.automation",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
};
