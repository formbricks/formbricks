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
import { TooManyRequestsError } from "@formbricks/types/errors";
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

  test("allows create requests with an API key and body tenant_id", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [{ workspaceId: "workspace_1", workspaceName: "Linked", permission: "manage" }],
    });

    const response = await authorizeEnvoyRequest(
      createRequest("http://localhost/api/envoy-auth/api/v3/feedbackRecords", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer fbk_test",
        },
        body: JSON.stringify({ tenant_id: feedbackDirectoryId }),
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-envoy-auth-headers-to-remove")).toBe("x-api-key,authorization,cookie");
    expect(mockCan).toHaveBeenCalledWith({ type: "apiKey", id: "key_1" }, "feedbackDirectory.write", {
      type: "feedbackDirectory",
      id: feedbackDirectoryId,
    });
  });

  // ENG-3658: Envoy forwards this body verbatim, and the Hub reads keys case-insensitively, so the
  // authorizer must refuse it rather than check only the exact `tenant_id`.
  test.each([
    ["create", "/api/v3/feedbackRecords"],
    ["semanticSearch", "/api/v3/feedbackRecords/search/semantic"],
  ])("refuses a %s body carrying a case variant of tenant_id", async (_op, path) => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [{ workspaceId: "workspace_1", workspaceName: "Linked", permission: "manage" }],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer fbk_test",
        },
        body: JSON.stringify({ tenant_id: feedbackDirectoryId, TENANT_ID: "clyy1234567890123456789012" }),
      })
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Ambiguous tenant_id");
    expect(response.headers.get("x-envoy-auth-headers-to-remove")).toBeNull();
    expect(mockCan).not.toHaveBeenCalled();
  });

  test("returns the gateway rate-limit 429 without running authorization", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [{ workspaceId: "workspace_1", workspaceName: "Linked", permission: "manage" }],
    });
    mockApplyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded", 30));

    const response = await authorizeEnvoyRequest(
      createRequest("http://localhost/api/envoy-auth/api/v3/feedbackRecords", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer fbk_test",
        },
        body: JSON.stringify({ tenant_id: feedbackDirectoryId }),
      })
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(response.headers.get("x-envoy-auth-headers-to-remove")).toBeNull();
    expect(await response.text()).toBe("Too Many Requests");
    expect(mockGetFeedbackDirectoryAuthContext).not.toHaveBeenCalled();
    expect(mockCan).not.toHaveBeenCalled();
  });

  test("returns 400 when bulkDelete is missing tenant_id", async () => {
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
        method: "DELETE",
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(400);
  });

  test("returns 400 for unsupported envoy auth routes", async () => {
    const response = await authorizeEnvoyRequest(
      createRequest("http://localhost/api/envoy-auth/api/v1/test")
    );

    expect(response.status).toBe(400);
  });

  test("returns 403 when record tenant lookup is not found", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });
    mockGetFeedbackRecordTenant.mockResolvedValue({
      data: null,
      error: {
        status: 404,
        message: "Not found",
        detail: "Not found",
      },
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records/${feedbackRecordId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(403);
  });

  test("returns 503 when record tenant lookup fails upstream", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: true, write: true } },
      workspacePermissions: [],
    });
    mockGetFeedbackRecordTenant.mockResolvedValue({
      data: null,
      error: {
        status: 503,
        message: "Upstream failed",
        detail: "Upstream failed",
      },
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records/${feedbackRecordId}`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(503);
  });

  test("allows similar feedback without tenant_id by resolving the record tenant", async () => {
    mockGetApiKeyFromHeaders.mockReturnValue("fbk_test");
    mockAuthenticateApiKeyFromHeaders.mockResolvedValue({
      type: "apiKey",
      apiKeyId: "key_1",
      organizationId: "org_1",
      organizationAccess: { accessControl: { read: false, write: false } },
      workspacePermissions: [{ workspaceId: "workspace_1", workspaceName: "Linked", permission: "read" }],
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records/${feedbackRecordId}/similar`, {
        headers: {
          "x-api-key": "fbk_test",
        },
      })
    );

    expect(response.status).toBe(200);
    expect(mockGetFeedbackRecordTenant).toHaveBeenCalledWith(feedbackRecordId);
    expect(mockGetFeedbackDirectoryAuthContext).toHaveBeenCalledWith(feedbackDirectoryId);
  });

  test("returns 401 for invalid explicit JWT even when a session cookie exists", async () => {
    mockGetBearerTokenFromHeaders.mockReturnValue("header.payload.signature");
    mockGetProxySession.mockResolvedValue({
      userId: "user_1",
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          authorization: "Bearer header.payload.signature",
          cookie: "next-auth.session-token=still-present",
        },
      })
    );

    expect(response.status).toBe(401);
    expect(mockGetProxySession).not.toHaveBeenCalled();
  });

  // ENG-1770: changing an existing record is organization-level, so there is no workspace-team fallback.
  test("allows PATCH requests with a valid gateway JWT, gated on the organization role", async () => {
    mockGetBearerTokenFromHeaders.mockReturnValue("header.payload.signature");
    mockVerifyFeedbackRecordsGatewayToken.mockReturnValue({ userId: "user_1" });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records/${feedbackRecordId}`, {
        method: "PATCH",
        headers: {
          authorization: "Bearer header.payload.signature",
        },
      })
    );

    expect(response.status).toBe(200);
    expect(mockCan).toHaveBeenCalledWith({ type: "user", id: "user_1" }, "organization.manage", {
      type: "organization",
      id: "org_1",
    });
  });

  test("allows session-authenticated list requests when no explicit credentials are present", async () => {
    mockGetProxySession.mockResolvedValue({
      userId: "user_2",
    });

    const response = await authorizeEnvoyRequest(
      createRequest(`http://localhost/api/envoy-auth/v1/feedback-records?tenant_id=${feedbackDirectoryId}`, {
        headers: {
          cookie: "next-auth.session-token=valid",
        },
      })
    );

    expect(response.status).toBe(200);
    expect(mockCan).toHaveBeenCalledWith({ type: "user", id: "user_2" }, "feedbackDirectory.read", {
      type: "feedbackDirectory",
      id: feedbackDirectoryId,
    });
  });
});
