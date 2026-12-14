import "server-only";
import { z } from "zod";
import { type GenerateTaxonomyRequestZodType, zTopicProcessingJob } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { problemBadGateway, problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import { requireTopicOrganizationAI } from "@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai";
import { createTaxonomyRun } from "@/modules/hub/service";
import { getTaxonomyJob } from "@/modules/hub/topic-jobs";
import { requireTopicDirectoryAccess } from "./access";
import type { TTopicDirectoryParams } from "./topic-operations";

/** API, app and MCP share admission; Hub freezes and coalesces the initial job under the dataset lock. */
export async function generateV3Taxonomy(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & { body: GenerateTaxonomyRequestZodType }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
    if (aiRefusal) return aiRefusal;
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    if (params.auditLog) {
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.targetId = access.tenantId;
      params.auditLog.newObject = { datasetId: access.tenantId };
    }
    const result = await createTaxonomyRun({
      scope_type: "directory",
      tenant_id: access.tenantId,
      actor_id: `${actor.type}:${actor.id}`,
    });
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance);
    const run = result.data.run;
    const id = z.uuid().safeParse(run.params?.classification_job_id);
    if (!id.success || run.tenant_id !== access.tenantId || run.scope_type !== "directory")
      return problemBadGateway(
        params.requestId,
        "The feedback store returned inconsistent initial-generation metadata.",
        params.instance
      );
    const received = await getTaxonomyJob(access.tenantId, id.data, params.requestId);
    if (received.error || !received.data)
      return hubErrorToProblemResponse(received.error, params.requestId, params.instance);
    if (received.data.kind !== "initial" || received.data.run_id !== run.id)
      return problemBadGateway(
        params.requestId,
        "The feedback store returned inconsistent initial-generation work.",
        params.instance
      );
    const { tenant_id: _tenant, ...job } = received.data;
    return successResponse(zTopicProcessingJob.parse(job), { requestId: params.requestId, status: 202 });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.generate",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}
