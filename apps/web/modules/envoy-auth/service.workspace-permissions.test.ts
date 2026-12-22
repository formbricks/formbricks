import {
  createRequest,
  feedbackDirectoryId,
  feedbackRecordId,
  mockApplyRateLimit,
  mockAuthenticateApiKeyFromHeaders,
  mockCan,
  mockGetApiKeyFromHeaders,
  mockGetBearerTokenFromHeaders,
  mockGetFeedbackDirectoryAuthContext,
  mockGetFeedbackRecordTenant,
  mockGetIsFeedbackDirectoriesEnabled,
  mockGetProxySession,
  mockUserFindUnique,
  mockVerifyFeedbackRecordsGatewayToken,
} from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { authorizeEnvoyRequest } from "./service";

describe("authorizeEnvoyRequest", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockApplyRateLimit.mockResolvedValue({ allowed: true });
    mockGetApiKeyFromHeaders.mockReturnValue(null);
    mockGetBearerTokenFromHeaders.mockReturnValue(null);
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue(null);
    mockGetProxySession.mockResolvedValue(null);
    mockVerifyFeedbackRecordsGatewayToken.mockImplementation(() => {
      throw new Error("invalid token");
    });
    mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
      organizationId: "org_1",
      workspaceIds: ["workspace_1"],
      isArchived: false,
    });
    mockGetFeedbackRecordTenant.mockResolvedValue({
      data: { tenantId: feedbackDirectoryId },
      error: null,
    });
    mockCan.mockResolvedValue(true);
    mockUserFindUnique.mockResolvedValue({ id: "user_1", isActive: true });
    mockGetIsFeedbackDirectoriesEnabled.mockResolvedValue(true);
  });

  test("returns 403 when an API key has no matching workspace or org-level access", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        method: "DELETE",
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
  });

  test("allows API key with workspace write permission on a linked workspace", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [
        {
          workspaceId: "workspace_1",
          workspaceName: "Workspace 1",
          permission: "write",
        },
      ],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        method: "POST",
        headers: {
          "x-api-key": "fbk_test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ tenant_id: feedbackDirectoryId }),
      })
    );

    expect(response.status).toBe(200);
  });

  test("denies a cross-org API key even with a matching workspace permission (ENG-1980)", async () => {
    // The directory belongs to org_2; the key belongs to org_1 but carries a workspace permission
    // whose workspaceId collides with one linked to the org_2 directory. Access must be denied by the
    // key-belongs-to-directory-org check — this is the exact cross-tenant path ENG-1980 closed.
    // Wiring-level guard: if authorizeFeedbackRecordsGatewayRequest ever passed the key's own
    // organizationId (instead of the directory's) into the org check, that check turns into a
    // tautology and this returns 200; the direct unit test on the pure function can't catch it.
    mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
      organizationId: "org_2",
      workspaceIds: ["workspace_1"],
      isArchived: false,
    });
    mockGetIsFeedbackDirectoriesEnabled.mockResolvedValue(true);
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [
        {
          workspaceId: "workspace_1",
          workspaceName: "Workspace 1",
          permission: "manage",
        },
      ],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
    expect(mockGetIsFeedbackDirectoriesEnabled).toHaveBeenCalledWith("org_2");
  });

  test("returns 403 when API key has read-only workspace permission for a write op", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [
        {
          workspaceId: "workspace_1",
          workspaceName: "Workspace 1",
          permission: "read",
        },
      ],
    });

    const response = await authorizeEnvoyRequest(
      createRequest("http://localhost/api/envoy-auth/api/v3/feedbackRecords", {
        method: "POST",
        headers: {
          "x-api-key": "fbk_test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ tenant_id: feedbackDirectoryId }),
      })
    );

    expect(response.status).toBe(403);
  });

  test("returns 403 when FRD has no workspace links and API key has no org-level access", async () => {
    mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
      organizationId: "org_1",
      workspaceIds: [],
      isArchived: false,
    });
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [
        {
          workspaceId: "workspace_1",
          workspaceName: "Workspace 1",
          permission: "manage",
        },
      ],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
  });

  test("denies an API key with only org-level access and no workspace match (org access does not grant feedback data)", async () => {
    mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
      organizationId: "org_1",
      workspaceIds: [],
      isArchived: false,
    });
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: false } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
  });

  test("returns 403 when unify feedback entitlement is disabled", async () => {
    mockGetIsFeedbackDirectoriesEnabled.mockResolvedValue(false);
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
    expect(mockGetIsFeedbackDirectoriesEnabled).toHaveBeenCalledWith("org_1");
  });

  test("returns 403 for archived directories", async () => {
    mockGetBearerTokenFromHeaders.mockReturnValue("header.payload.signature");
    mockVerifyFeedbackRecordsGatewayToken.mockReturnValue({ userId: "user_1" });
    mockGetFeedbackDirectoryAuthContext.mockResolvedValue({
      organizationId: "org_1",
      workspaceIds: ["workspace_1"],
      isArchived: true,
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          authorization: "Bearer header.payload.signature",
        },
      })
    );

    expect(response.status).toBe(403);
  });

  test("returns 400 for lookalike route prefixes that are not actual feedback-records paths", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(
        `http://localhost/api/envoy-auth/api/v3/feedbackRecordsFoo?tenant_id=${feedbackDirectoryId}`,
        {
          headers: {
            authorization: "Bearer fbk_test",
          },
        }
      )
    );

    expect(response.status).toBe(400);
  });

  test("handles HEAD requests through the generic service instead of 405ing at Next.js", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records/${feedbackRecordId}`, {
        method: "HEAD",
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(400);
  });

  test("handles OPTIONS requests through the generic service instead of 405ing at Next.js", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });

    const response = await authorizeEnvoyRequest(
      createRequest("http://localhost/api/envoy-auth/v1/feedback-records", {
        method: "OPTIONS",
        headers: {
          authorization: "Bearer fbk_test",
        },
      })
    );

    expect(response.status).toBe(400);
  });
});
