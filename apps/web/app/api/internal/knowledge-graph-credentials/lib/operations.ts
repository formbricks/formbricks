import "server-only";
import { requireOrgActionAccess } from "@/app/api/internal/lib/organization-access";
import { problemForbidden, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import {
  getApiKeyKnowledgeGraphAccess,
  getMcpKnowledgeGraphAccess,
  setApiKeyKnowledgeGraphAccess,
  setMcpKnowledgeGraphAccess,
} from "@/modules/ee/knowledge-graphs/lib/credential-access";
import { knowledgeGraphOperationError } from "@/modules/ee/knowledge-graphs/lib/operation-errors";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";

type TCredentialRequest = {
  authentication: TV3Authentication;
  organizationId: string;
  credentialType: "apiKey" | "mcpGrant";
  credentialId: string;
  requestId: string;
  instance?: string;
};

export const authorizeKnowledgeGraphCredentialIssuer = async (
  params: Pick<TCredentialRequest, "authentication" | "organizationId" | "requestId" | "instance">
) => {
  if (
    !params.authentication ||
    !("user" in params.authentication) ||
    "mcpCredential" in params.authentication
  ) {
    return problemUnauthorized(params.requestId, "Session required", params.instance);
  }
  const access = await requireOrgActionAccess({ ...params, action: "organization.manage" });
  if (access instanceof Response) return access;
  if (!(await getIsTopicLabelingEnabled(access.organizationId))) {
    return problemForbidden(
      params.requestId,
      "Topic labeling requires Feedback Datasets and the Topic labeling add-on",
      params.instance
    );
  }
  return access;
};

/** Issuance is a browser-only org administration action; OAuth can select only its issuer's own connection. */
export const readKnowledgeGraphCredentialOperation = async (
  params: TCredentialRequest & { cursor?: string }
) => {
  const access = await authorizeKnowledgeGraphCredentialIssuer(params);
  if (access instanceof Response) return access;
  try {
    const result =
      params.credentialType === "apiKey"
        ? await getApiKeyKnowledgeGraphAccess(
            access.organizationId,
            params.credentialId,
            params.cursor ?? null
          )
        : await getMcpKnowledgeGraphAccess(
            access.organizationId,
            access.userId,
            params.credentialId,
            params.cursor ?? null
          );
    return successResponse(result, { requestId: params.requestId });
  } catch (error) {
    return knowledgeGraphOperationError(error, params.requestId, params.instance);
  }
};

export const updateKnowledgeGraphCredentialOperation = async (
  params: TCredentialRequest & { body: unknown; auditLog?: TV3AuditLog }
) => {
  const access = await authorizeKnowledgeGraphCredentialIssuer(params);
  if (access instanceof Response) return access;
  if (params.auditLog) {
    params.auditLog.organizationId = access.organizationId;
    params.auditLog.targetId = access.organizationId;
  }
  try {
    const result =
      params.credentialType === "apiKey"
        ? await setApiKeyKnowledgeGraphAccess(access.organizationId, params.credentialId, params.body)
        : await setMcpKnowledgeGraphAccess(
            access.organizationId,
            access.userId,
            params.credentialId,
            params.body
          );
    if (params.auditLog)
      params.auditLog.newObject = {
        credentialType: params.credentialType,
        credentialId: params.credentialId,
        canCreate: result.canCreate,
        grantCount: result.grants.length,
        hasMoreGrants: result.nextCursor !== null,
      };
    return successResponse(result, { requestId: params.requestId });
  } catch (error) {
    return knowledgeGraphOperationError(error, params.requestId, params.instance);
  }
};
