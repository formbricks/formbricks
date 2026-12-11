import "server-only";
import type { z } from "zod";
import { logger } from "@formbricks/logger";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TTopicDirectoryParams } from "@/app/api/v3/taxonomy/lib/topic-operations";
import { requireTopicOrganizationAI } from "@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai";
import { createTaxonomyDraft, getCurrentTaxonomyDraft } from "@/modules/hub/topic-drafts";
import type { ZCreateDraft } from "../schemas";
import { requireTopicDraftAccess } from "./access";

export async function getCurrentV3TaxonomyDraft(params: TTopicDirectoryParams): Promise<Response> {
  try {
    const access = await requireTopicDraftAccess(params);
    if (!access.ok) return access.response;
    const result = await getCurrentTaxonomyDraft(access.tenantId, params.requestId);
    if (result.error) return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return draftOperationError(error, params, "taxonomy.drafts.current");
  }
}

export async function createV3TaxonomyDraft(
  params: TTopicDirectoryParams & { body: z.infer<typeof ZCreateDraft> }
): Promise<Response> {
  try {
    const access = await requireTopicDraftAccess(params);
    if (!access.ok) return access.response;
    const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
    if (aiRefusal) return aiRefusal;
    if (params.auditLog) {
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.targetId = params.body.treeId;
    }
    const result = await createTaxonomyDraft(access.tenantId, access.actorId, params.body, params.requestId);
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    if (params.auditLog) {
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.targetId = result.data.id;
      params.auditLog.newObject = {
        datasetId: access.tenantId,
        draftId: result.data.id,
        mutationId: params.body.mutationId,
      };
    }
    return successResponse(result.data, { requestId: params.requestId, status: 202 });
  } catch (error) {
    return draftOperationError(error, params, "taxonomy.drafts.create");
  }
}

export const draftOperationError = (
  error: unknown,
  params: TTopicDirectoryParams,
  operation: string
): Response =>
  mapV3ThrownError(error, {
    requestId: params.requestId,
    instance: params.instance,
    operation,
    log: logger.withContext({ requestId: params.requestId }),
  });
