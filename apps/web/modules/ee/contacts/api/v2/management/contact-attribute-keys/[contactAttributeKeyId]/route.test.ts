import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import type { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { DELETE, GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  authenticatedApiClient: vi.fn(),
  checkContactsEnabledApiV2: vi.fn(),
  deleteContactAttributeKey: vi.fn(),
  findApiKeyWorkspaceOnDirectory: vi.fn(),
  getContactAttributeKey: vi.fn(),
  handleApiError: vi.fn(),
  successResponse: vi.fn(),
  updateContactAttributeKey: vi.fn(),
  withCallerWorkspace: vi.fn(),
}));

vi.mock("@/lib/authorization/permission-action", () => ({
  getWorkspaceAuthorizationActionForMethod: vi.fn((method: string) => `workspace.${method.toLowerCase()}`),
}));
vi.mock("@/modules/api/v2/auth/authenticated-api-client", () => ({
  authenticatedApiClient: mocks.authenticatedApiClient,
}));
vi.mock("@/modules/api/v2/lib/response", () => ({
  responses: { successResponse: mocks.successResponse },
}));
vi.mock("@/modules/api/v2/lib/utils", () => ({ handleApiError: mocks.handleApiError }));
vi.mock(
  "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/[contactAttributeKeyId]/lib/contact-attribute-key",
  () => ({
    deleteContactAttributeKey: mocks.deleteContactAttributeKey,
    getContactAttributeKey: mocks.getContactAttributeKey,
    updateContactAttributeKey: mocks.updateContactAttributeKey,
  })
);
vi.mock("@/modules/ee/contacts/lib/api-key-directory-access", () => ({
  findApiKeyWorkspaceOnDirectory: mocks.findApiKeyWorkspaceOnDirectory,
}));
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", () => ({
  withCallerWorkspace: mocks.withCallerWorkspace,
}));
vi.mock("@/modules/ee/license-check/lib/contacts-api-guard", () => ({
  checkContactsEnabledApiV2: mocks.checkContactsEnabledApiV2,
}));

const keyId = "clkey000000000000000000001";
const params = { contactAttributeKeyId: keyId };
const props = { params: Promise.resolve(params) };
const request = new Request(
  `http://localhost/api/v2/management/contact-attribute-keys/${keyId}`
) as NextRequest;
const authentication = {
  type: "apiKey",
  apiKeyId: "key-1",
  organizationId: "org-1",
  workspacePermissions: [{ workspaceId: "ws-1" }],
  organizationAccess: { accessControl: { read: true, write: true } },
} as TAuthenticationApiKey;
const key = { id: keyId, key: "plan", type: "custom", isUnique: false, directoryId: "dir-1" };
const auditLog = { action: "updated", targetType: "contactAttributeKey", status: "failure" } as {
  targetId?: string;
  oldObject?: unknown;
  newObject?: unknown;
};
let parsedInput: { params: typeof params; body?: { name?: string } };

const apiError = (type: string) => ({ type, details: [] });

beforeEach(() => {
  vi.clearAllMocks();
  parsedInput = { params, body: { name: "Plan 2" } };
  mocks.authenticatedApiClient.mockImplementation(
    async ({ handler }: Parameters<typeof authenticatedApiClient>[0]) =>
      await handler({ request, authentication, parsedInput, auditLog } as never)
  );
  mocks.handleApiError.mockImplementation((_request: unknown, error: unknown) =>
    Response.json(error, { status: 400 })
  );
  mocks.successResponse.mockImplementation((body: unknown) => Response.json(body));
  mocks.checkContactsEnabledApiV2.mockResolvedValue(null);
  mocks.getContactAttributeKey.mockResolvedValue({ ok: true, data: key });
  mocks.findApiKeyWorkspaceOnDirectory.mockResolvedValue("ws-1");
  mocks.withCallerWorkspace.mockImplementation((attributeKey: object, workspaceId: string) => ({
    ...attributeKey,
    workspaceId,
  }));
  mocks.updateContactAttributeKey.mockResolvedValue({ ok: true, data: { ...key, name: "Plan 2" } });
  mocks.deleteContactAttributeKey.mockResolvedValue({ ok: true, data: key });
  delete auditLog.targetId;
  delete auditLog.oldObject;
  delete auditLog.newObject;
});

describe("GET /management/contact-attribute-keys/{contactAttributeKeyId}", () => {
  test("refuses when contacts are not enabled", async () => {
    mocks.checkContactsEnabledApiV2.mockResolvedValue(apiError("forbidden"));

    const response = await GET(request, props);

    expect(response.status).toBe(400);
    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("forbidden"));
    expect(mocks.getContactAttributeKey).not.toHaveBeenCalled();
  });

  test("returns the lookup error", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: false, error: apiError("not_found") });

    await GET(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("not_found"));
  });

  test("refuses a key that reaches no workspace of the directory", async () => {
    mocks.findApiKeyWorkspaceOnDirectory.mockResolvedValue(null);

    await GET(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(request, {
      type: "unauthorized",
      details: [{ field: "environment", issue: "unauthorized" }],
    });
    expect(mocks.successResponse).not.toHaveBeenCalled();
  });

  test("authorizes through the directory and reports the key in the caller's workspace", async () => {
    const response = await GET(request, props);

    expect(mocks.findApiKeyWorkspaceOnDirectory).toHaveBeenCalledWith("key-1", "workspace.get", "dir-1", [
      "ws-1",
    ]);
    expect(mocks.successResponse).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: keyId, workspaceId: "ws-1" }),
    });
    expect(response.status).toBe(200);
  });
});

describe("PUT /management/contact-attribute-keys/{contactAttributeKeyId}", () => {
  test("targets the audit entry and stops when contacts are not enabled", async () => {
    mocks.checkContactsEnabledApiV2.mockResolvedValue(apiError("forbidden"));

    await PUT(request, props);

    expect(auditLog.targetId).toBe(keyId);
    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("forbidden"), auditLog);
  });

  test("returns the lookup error and records the audit target", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: false, error: apiError("not_found") });

    await PUT(request, props);

    expect(auditLog.targetId).toBe(keyId);
    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("not_found"), auditLog);
  });

  test("refuses a key that reaches no workspace of the directory", async () => {
    mocks.findApiKeyWorkspaceOnDirectory.mockResolvedValue(null);

    await PUT(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      { type: "unauthorized", details: [{ field: "environment", issue: "unauthorized" }] },
      auditLog
    );
  });

  test("refuses to update a default key", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: true, data: { ...key, type: "default" } });

    await PUT(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      {
        type: "bad_request",
        details: [{ field: "contactAttributeKey", issue: "cannot update default contact attribute key" }],
      },
      auditLog
    );
    expect(mocks.updateContactAttributeKey).not.toHaveBeenCalled();
  });

  test("refuses to update a unique key", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: true, data: { ...key, isUnique: true } });

    await PUT(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      {
        type: "bad_request",
        details: [{ field: "contactAttributeKey", issue: "cannot update unique contact attribute key" }],
      },
      auditLog
    );
    expect(mocks.updateContactAttributeKey).not.toHaveBeenCalled();
  });

  test("returns the update error", async () => {
    mocks.updateContactAttributeKey.mockResolvedValue({ ok: false, error: apiError("conflict") });

    await PUT(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("conflict"), auditLog);
  });

  test("updates the key and records the audit snapshot", async () => {
    const response = await PUT(request, props);

    expect(mocks.updateContactAttributeKey).toHaveBeenCalledWith(keyId, "ws-1", { name: "Plan 2" });
    expect(auditLog.oldObject).toEqual(expect.objectContaining({ id: keyId, workspaceId: "ws-1" }));
    expect(auditLog.newObject).toEqual(expect.objectContaining({ id: keyId, name: "Plan 2" }));
    expect(mocks.successResponse).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
  });
});

describe("DELETE /management/contact-attribute-keys/{contactAttributeKeyId}", () => {
  test("targets the audit entry and stops when contacts are not enabled", async () => {
    mocks.checkContactsEnabledApiV2.mockResolvedValue(apiError("forbidden"));

    await DELETE(request, props);

    expect(auditLog.targetId).toBe(keyId);
    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("forbidden"), auditLog);
  });

  test("returns the lookup error and records the audit target", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: false, error: apiError("not_found") });

    await DELETE(request, props);

    expect(auditLog.targetId).toBe(keyId);
    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("not_found"), auditLog);
  });

  test("refuses a key that reaches no workspace of the directory", async () => {
    mocks.findApiKeyWorkspaceOnDirectory.mockResolvedValue(null);

    await DELETE(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      { type: "unauthorized", details: [{ field: "environment", issue: "unauthorized" }] },
      auditLog
    );
  });

  test("refuses to delete a default key", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: true, data: { ...key, type: "default" } });

    await DELETE(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      {
        type: "bad_request",
        details: [{ field: "contactAttributeKey", issue: "cannot delete default contact attribute key" }],
      },
      auditLog
    );
    expect(mocks.deleteContactAttributeKey).not.toHaveBeenCalled();
  });

  test("refuses to delete a unique key", async () => {
    mocks.getContactAttributeKey.mockResolvedValue({ ok: true, data: { ...key, isUnique: true } });

    await DELETE(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(
      request,
      {
        type: "bad_request",
        details: [{ field: "contactAttributeKey", issue: "cannot delete unique contactAttributeKey" }],
      },
      auditLog
    );
    expect(mocks.deleteContactAttributeKey).not.toHaveBeenCalled();
  });

  test("returns the delete error", async () => {
    mocks.deleteContactAttributeKey.mockResolvedValue({ ok: false, error: apiError("conflict") });

    await DELETE(request, props);

    expect(mocks.handleApiError).toHaveBeenCalledWith(request, apiError("conflict"), auditLog);
  });

  test("deletes the key and records the audit snapshot", async () => {
    const response = await DELETE(request, props);

    expect(mocks.deleteContactAttributeKey).toHaveBeenCalledWith(keyId, "ws-1");
    expect(auditLog.oldObject).toEqual(expect.objectContaining({ id: keyId, workspaceId: "ws-1" }));
    expect(mocks.successResponse).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
  });
});
