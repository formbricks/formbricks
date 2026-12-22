import "server-only";
import type {
  CreateTaxonomyTopicRequestZodType,
  MergeTaxonomyTopicRequestZodType,
  MoveTaxonomyTopicRequestZodType,
  RemoveTaxonomyTopicRequestZodType,
  RenameTaxonomyTopicRequestZodType,
  TopicMutationZodType,
} from "@formbricks/api-v3-schemas";
import { logger } from "@formbricks/logger";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { hubErrorToProblemResponse } from "@/app/api/v3/lib/hub-errors";
import { createdResponse, problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { invalidateDatasetTopics } from "@/modules/ee/analysis/lib/dataset-topics";
import {
  createTaxonomyTopic,
  mergeTaxonomyTopic,
  moveTaxonomyTopic,
  removeTaxonomyTopic,
  renameTaxonomyTopic,
} from "@/modules/hub/topic-mutations";
import { getTaxonomyTopicTree } from "@/modules/hub/topic-tree";
import { requireTopicDirectoryAccess } from "./access";

export type TTopicDirectoryParams = Parameters<typeof requireTopicDirectoryAccess>[0] & {
  auditLog?: TV3AuditLog;
};

/** Shared by the public route and thin MCP adapter; every read resolves current resource authority. */
export async function getV3TaxonomyTopics(params: TTopicDirectoryParams): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess(params);
    if (!access.ok) return access.response;
    const result = await getTaxonomyTopicTree(access.tenantId, params.requestId);
    if (result.error || !result.data) {
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic tree", resourceId: params.datasetId },
      });
    }
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.read",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function createV3TaxonomyTopic(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: CreateTaxonomyTopicRequestZodType;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    setTopicAuditContext(params, access.organizationId, access.tenantId);
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const result = await createTaxonomyTopic(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Parent topic", resourceId: params.body.parentId },
      });
    recordTopicAuditResult(params, access.tenantId, result.data);
    await invalidateDatasetTopics(access.tenantId);
    return createdResponse(result.data, {
      requestId: params.requestId,
      location: `/api/v3/taxonomy/topics/${result.data.topic_id}`,
    });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.create",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function renameV3TaxonomyTopic(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: RenameTaxonomyTopicRequestZodType;
    topicId: string;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    setTopicAuditContext(params, access.organizationId, access.tenantId);
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const result = await renameTaxonomyTopic(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.topicId,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic", resourceId: params.topicId },
      });
    recordTopicAuditResult(params, access.tenantId, result.data);
    await invalidateDatasetTopics(access.tenantId);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.rename",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function moveV3TaxonomyTopic(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: MoveTaxonomyTopicRequestZodType;
    topicId: string;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    setTopicAuditContext(params, access.organizationId, access.tenantId);
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const result = await moveTaxonomyTopic(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.topicId,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic", resourceId: params.topicId },
      });
    recordTopicAuditResult(params, access.tenantId, result.data);
    await invalidateDatasetTopics(access.tenantId);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.move",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function mergeV3TaxonomyTopic(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: MergeTaxonomyTopicRequestZodType;
    topicId: string;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    setTopicAuditContext(params, access.organizationId, access.tenantId);
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const result = await mergeTaxonomyTopic(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.topicId,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic", resourceId: params.topicId },
      });
    recordTopicAuditResult(params, access.tenantId, result.data);
    await invalidateDatasetTopics(access.tenantId);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.merge",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

export async function removeV3TaxonomyTopic(
  params: Omit<TTopicDirectoryParams, "workspaceId" | "datasetId"> & {
    body: RemoveTaxonomyTopicRequestZodType;
    topicId: string;
  }
): Promise<Response> {
  try {
    const access = await requireTopicDirectoryAccess({ ...params, ...params.body }, "manage");
    if (!access.ok) return access.response;
    setTopicAuditContext(params, access.organizationId, access.tenantId);
    const actor = getV3AuthorizationActor(params.authentication);
    if (!actor) return problemForbidden(params.requestId, undefined, params.instance);
    const result = await removeTaxonomyTopic(
      access.tenantId,
      `${actor.type}:${actor.id}`,
      params.topicId,
      params.body,
      params.requestId
    );
    if (result.error || !result.data)
      return hubErrorToProblemResponse(result.error, params.requestId, params.instance, {
        notFound: { resourceType: "Topic", resourceId: params.topicId },
      });
    recordTopicAuditResult(params, access.tenantId, result.data);
    await invalidateDatasetTopics(access.tenantId);
    return successResponse(result.data, { requestId: params.requestId });
  } catch (error) {
    return mapV3ThrownError(error, {
      requestId: params.requestId,
      instance: params.instance,
      operation: "taxonomy.topics.remove",
      log: logger.withContext({ requestId: params.requestId }),
    });
  }
}

type TTopicAuditParams = {
  auditLog?: TV3AuditLog;
  topicId?: string;
  body: { expectedRevision: number; mutationId: string };
};
const setTopicAuditContext = (params: TTopicAuditParams, organizationId: string, datasetId: string) => {
  if (!params.auditLog) return;
  params.auditLog.organizationId = organizationId;
  if (params.topicId) params.auditLog.targetId = params.topicId;
  params.auditLog.oldObject = { datasetId, topicId: params.topicId, revision: params.body.expectedRevision };
};
const recordTopicAuditResult = (
  params: TTopicAuditParams,
  datasetId: string,
  result: TopicMutationZodType
) => {
  if (!params.auditLog) return;
  params.auditLog.targetId = result.topic_id;
  params.auditLog.newObject = {
    datasetId,
    topicId: result.topic_id,
    sourceTopicId: params.topicId,
    revision: result.revision,
    mutationId: params.body.mutationId,
  };
};
