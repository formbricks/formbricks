import { logger } from "@formbricks/logger";
import { TAuthenticationApiKey } from "@formbricks/types/auth";
import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import { parseApiKeyV2 } from "@/lib/crypto";
import { getApiKeyKnowledgeGraphScopes } from "@/lib/knowledge-graphs/api-key-scopes";
import { getApiKeyHeader } from "@/modules/api/lib/api-key-header";
import { getApiKeyWithPermissions } from "@/modules/organization/settings/api-keys/lib/api-key";

type THeadersLike = Pick<Headers, "get">;

const BEARER_PREFIX = "bearer ";

export const getBearerTokenFromHeaders = (headers: THeadersLike): string | null => {
  const authorizationHeader = headers.get("authorization")?.trim();
  if (!authorizationHeader) {
    return null;
  }

  const lowerCasedAuthorizationHeader = authorizationHeader.toLowerCase();
  if (!lowerCasedAuthorizationHeader.startsWith(BEARER_PREFIX)) {
    return null;
  }

  const token = authorizationHeader.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : null;
};
export const getApiKeyFromHeaders = (headers: THeadersLike): string | null => {
  const apiKeyHeader = getApiKeyHeader(headers);
  if (apiKeyHeader) {
    return apiKeyHeader;
  }

  const bearerToken = getBearerTokenFromHeaders(headers);
  if (!bearerToken || !parseApiKeyV2(bearerToken)) {
    return null;
  }

  return bearerToken;
};

export type AuthenticateApiKeyOptions = {
  allowOrganizationOnlyApiKey?: boolean;
  /** KG operations and MCP may accept a key with explicit graph rights and no workspace access. */
  allowKnowledgeGraphOnlyApiKey?: boolean;
  /**
   * With {@link allowOrganizationOnlyApiKey}: admit only a key that holds no workspace grant at all, not
   * one whose every grant was dropped as cross-organization (ENG-1749). Such a key's rows still project
   * workspace relations into SpiceDB, where `can()` reads them without this filter, so it is not
   * organization-only in effect. Routes that authorize organization-only work (the contact directories,
   * MCP) set it; the v1/v2 organization routes that predate the distinction keep admitting the key.
   */
  requireNoWorkspaceGrants?: boolean;
};

export const authenticateApiKeyFromHeaders = async (
  headers: THeadersLike,
  options: AuthenticateApiKeyOptions = {}
): Promise<TAuthenticationApiKey | null> => {
  const apiKey = getApiKeyFromHeaders(headers);
  if (!apiKey) {
    return null;
  }

  const apiKeyData = await getApiKeyWithPermissions(apiKey);
  if (!apiKeyData) {
    return null;
  }

  // ENG-1749 defense-in-depth: only honor workspace permissions whose workspace belongs to the
  // key's own organization. API keys are org-scoped, so a permission on a foreign workspace is
  // always illegitimate (it can only exist from a pre-fix bug/exploit). Filtering here — the single
  // point where the permission list is built — protects every consumer, including the read/list
  // routes that authorize off this list directly rather than through resolveBodyIdsV2.
  const apiKeyWorkspaces = apiKeyData.apiKeyWorkspaces ?? [];
  const sameOrganizationWorkspacePermissions = apiKeyWorkspaces.filter(
    (workspacePermission) => workspacePermission.workspace.organizationId === apiKeyData.organizationId
  );
  const crossOrganizationGrantCount = apiKeyWorkspaces.length - sameOrganizationWorkspacePermissions.length;

  if (crossOrganizationGrantCount > 0) {
    logger.warn(
      { component: "authorization", crossOrganizationGrantCount },
      "Cross-organization API-key workspace grants were filtered"
    );
  }

  const workspacePermissions = sameOrganizationWorkspacePermissions.map((workspacePermission) => ({
    permission: workspacePermission.permission,
    workspaceId: workspacePermission.workspaceId,
    workspaceName: workspacePermission.workspace.name,
  }));

  // Reject org-only API keys for routes that require workspace-scoped permissions
  // (those routes opt in via allowOrganizationOnlyApiKey when an org-only key is acceptable).
  // Uses the filtered list so a key left with only cross-org (now-dropped) permissions is treated
  // as having no workspace access.
  if (workspacePermissions.length === 0 && options.requireNoWorkspaceGrants && apiKeyWorkspaces.length > 0) {
    return null;
  }
  const authentication: TAuthenticationApiKey = {
    type: "apiKey",
    workspacePermissions,
    apiKeyId: apiKeyData.id,
    organizationId: apiKeyData.organizationId,
    organizationAccess: apiKeyData.organizationAccess,
  };
  if (options.allowKnowledgeGraphOnlyApiKey) {
    authentication.knowledgeGraphScopes = getApiKeyKnowledgeGraphScopes(authentication);
  }
  const hasOrganizationAccess = Object.values(authentication.organizationAccess).some(
    (access) => isStoredFlagEnabled(access?.read) || isStoredFlagEnabled(access?.write)
  );
  if (
    !(options.allowOrganizationOnlyApiKey && hasOrganizationAccess) &&
    workspacePermissions.length === 0 &&
    !authentication.knowledgeGraphScopes?.length
  ) {
    return null;
  }
  return authentication;
};
