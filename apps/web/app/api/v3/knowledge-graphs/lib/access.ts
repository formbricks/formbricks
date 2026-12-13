import "server-only";
import { logger } from "@formbricks/logger";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemForbidden, problemUnauthorized } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { getKnowledgeGraphAuthorizationScope } from "@/lib/authorization/knowledge-graph-scope";
import { knowledgeGraphOperationError } from "@/modules/ee/knowledge-graphs/lib/operation-errors";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";

export type TV3KnowledgeGraphRequest = {
  authentication: TV3Authentication;
  requestId: string;
  instance?: string;
  auditLog?: TV3AuditLog;
};

export const authorizeKnowledgeGraphOrganization = async (
  params: TV3KnowledgeGraphRequest,
  organizationId: string,
  permission: "read" | "create"
) => {
  const actor = getV3AuthorizationActor(params.authentication);
  if (!actor) return problemUnauthorized(params.requestId, "Not authenticated", params.instance);
  if (
    !(await can(actor, `knowledgeGraphOrganization.${permission}`, {
      type: "knowledgeGraphOrganization",
      id: organizationId,
    }))
  )
    return problemForbidden(params.requestId, undefined, params.instance);
  if (!(await getIsTopicLabelingEnabled(organizationId)))
    return problemForbidden(
      params.requestId,
      "Topic labeling requires Feedback Datasets and the Topic labeling add-on",
      params.instance
    );
  return { organizationId, actor };
};

export const authorizeKnowledgeGraph = async (
  params: TV3KnowledgeGraphRequest,
  knowledgeGraphId: string,
  permission: "read" | "manage"
) => {
  const actor = getV3AuthorizationActor(params.authentication);
  if (!actor) return problemUnauthorized(params.requestId, "Not authenticated", params.instance);
  const scope = await getKnowledgeGraphAuthorizationScope(knowledgeGraphId);
  if (
    !scope ||
    !(await can(actor, `knowledgeGraph.${permission}`, { type: "knowledgeGraph", id: knowledgeGraphId }))
  )
    return problemForbidden(params.requestId, undefined, params.instance);
  if (!(await getIsTopicLabelingEnabled(scope.organizationId)))
    return problemForbidden(
      params.requestId,
      "Topic labeling requires Feedback Datasets and the Topic labeling add-on",
      params.instance
    );
  return { organizationId: scope.organizationId, actor };
};

/** HTTP and MCP share the same domain failures; unexpected failures remain content-free problems. */
export const runKnowledgeGraphOperation = async (
  params: TV3KnowledgeGraphRequest,
  operation: string,
  execute: () => Promise<Response>
): Promise<Response> => {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof ResourceNotFoundError)
      return problemForbidden(params.requestId, undefined, params.instance);
    try {
      return knowledgeGraphOperationError(error, params.requestId, params.instance);
    } catch (unexpected) {
      return mapV3ThrownError(unexpected, {
        requestId: params.requestId,
        instance: params.instance ?? "/api/v3/knowledge-graphs",
        operation,
        log: logger.withContext({ requestId: params.requestId }),
      });
    }
  }
};

/** Reassigning workspace context remains organization administration, also for a Knowledge Graphs API key. */
export const authorizeKnowledgeGraphAssignmentAdministration = async (
  params: TV3KnowledgeGraphRequest,
  organizationId: string
) => {
  const actor = getV3AuthorizationActor(params.authentication);
  if (!actor) return problemUnauthorized(params.requestId, "Not authenticated", params.instance);
  if (
    actor.type !== "user" ||
    !(await can(actor, "organization.manage", { type: "organization", id: organizationId }))
  )
    return problemForbidden(params.requestId, undefined, params.instance);
  return { actor, organizationId };
};
