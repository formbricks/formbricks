import "server-only";
import type { RefreshTaxonomyRequestZodType, ResumeTaxonomyRequestZodType } from "@formbricks/api-v3-schemas";
import { zTopicProcessingJob } from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { problemForbidden, problemNotFound, successResponse } from "@/app/api/v3/lib/response";
import { requireTopicOrganizationAI } from "@/modules/ee/unify-feedback/topics-subtopics/lib/organization-ai";
import { getTaxonomyJob, refreshTaxonomy, resumeTaxonomyJob } from "@/modules/hub/topic-jobs";
import { requireTopicDirectoryAccess } from "./access";
import type { TTopicDirectoryParams } from "./topic-operations";

export async function refreshV3Taxonomy(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & { body: RefreshTaxonomyRequestZodType }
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
      params.auditLog.targetId = params.body.treeId;
      params.auditLog.newObject = { datasetId: access.tenantId, mutationId: params.body.mutationId };
    }
    const result = await refreshTaxonomy(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic tree", resourceId: params.body.treeId },
      });
    if (result.data.kind === "draft" || result.data.kind === "draft_catchup")
      return problemNotFound(params.requestId, "Topic job", result.data.id, params.instance);
    const { tenant_id: _tenant, ...job } = result.data;
    return successResponse(zTopicProcessingJob.parse(job), { requestId: params.requestId, status: 202 });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.refresh",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function getV3TaxonomyJob(params: TTopicDirectoryParams & { jobId: string }): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess(params);
    if (!access.ok) return access.response;
    const result = await getTaxonomyJob(access.tenantId, params.jobId, params.requestId);
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic job", resourceId: params.jobId },
      });
    if (result.data.kind === "draft" || result.data.kind === "draft_catchup")
      return problemNotFound(params.requestId, "Topic job", params.jobId, params.instance);
    const { tenant_id: _tenant, ...job } = result.data;
    return successResponse(zTopicProcessingJob.parse(job), { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.jobs.read",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function resumeV3TaxonomyJob(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    jobId: string;
    body: ResumeTaxonomyRequestZodType;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    const aiRefusal = await requireTopicOrganizationAI(access.organizationId, params);
    if (aiRefusal) return aiRefusal;
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const receiving = await getTaxonomyJob(access.tenantId, params.jobId, params.requestId);
    if (receiving.error || !receiving.data)
      return hubErrorToProblemResponse(receiving.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic job", resourceId: params.jobId },
      });
    if (receiving.data.kind === "draft" || receiving.data.kind === "draft_catchup")
      return problemNotFound(params.requestId, "Topic job", params.jobId, params.instance);
    if (params.auditLog) {
      params.auditLog.organizationId = access.organizationId;
      params.auditLog.targetId = params.jobId;
      params.auditLog.newObject = {
        datasetId: access.tenantId,
        jobId: params.jobId,
        mutationId: params.body.mutationId,
      };
    }
    const result = await resumeTaxonomyJob(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.jobId,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic job", resourceId: params.jobId },
      });
    const { tenant_id: _tenant, ...job } = result.data;
    return successResponse(zTopicProcessingJob.parse(job), { requestId: params.requestId, status: 202 });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.jobs.resume",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}
