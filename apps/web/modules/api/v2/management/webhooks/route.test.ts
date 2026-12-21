import { beforeEach, describe, expect, test, vi } from "vitest";
import type { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { POST } from "./route";
import { ZWebhookCreateInput } from "./types/webhooks";

const mocks = vi.hoisted(() => ({
  authenticatedApiClient: vi.fn(),
  createWebhook: vi.fn(),
}));

vi.mock("@/modules/api/v2/auth/authenticated-api-client", () => ({
  authenticatedApiClient: mocks.authenticatedApiClient,
}));
vi.mock("@/modules/api/v2/management/lib/workspace-resolver", () => ({ resolveBodyIdsV2: vi.fn() }));
vi.mock("./lib/webhook", () => ({ createWebhook: mocks.createWebhook, getWebhooks: vi.fn() }));

const request = new Request("http://localhost/api/v2/management/webhooks", { method: "POST" });

const webhookFields = {
  name: "Webhook",
  url: "https://example.com",
  source: "user",
  triggers: ["responseCreated"],
  surveyIds: [],
};

const handleWithBody = (body: Record<string, unknown>) =>
  mocks.authenticatedApiClient.mockImplementation(
    async ({ handler }: Parameters<typeof authenticatedApiClient>[0]) =>
      await handler({
        request,
        auditLog: undefined,
        authentication: { apiKeyId: "api-key-1", organizationId: "organization-1" },
        parsedInput: { body },
      } as never)
  );

describe("POST /management/webhooks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("creates the webhook from its own fields only, leaving out the environmentId alias", async () => {
    const workspaceId = "cld1234567890abcdef123456";
    handleWithBody({ ...webhookFields, workspaceId, environmentId: "legacy-environment-id" });
    mocks.createWebhook.mockResolvedValueOnce({ ok: true, data: { id: "webhook-1" } });

    const response = await POST(request as never);

    expect(response.status).toBe(201);
    expect(mocks.createWebhook).toHaveBeenCalledWith({ ...webhookFields, workspaceId });
  });

  test("rejects a missing workspaceId before creating", async () => {
    handleWithBody(webhookFields);

    const response = await POST(request as never);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 400,
        message: "Bad Request",
        details: [{ field: "workspaceId", issue: "workspaceId must be provided" }],
      },
    });
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });
});

describe("ZWebhookCreateInput", () => {
  const base = {
    name: "Webhook",
    url: "https://example.com",
    source: "user" as const,
    triggers: ["responseCreated" as const],
    surveyIds: [],
  };

  test("accepts environmentId as the workspaceId alias", () => {
    expect(
      ZWebhookCreateInput.safeParse({ ...base, environmentId: "cld1234567890abcdef123456" }).success
    ).toBe(true);
  });

  test("requires workspaceId or environmentId", () => {
    expect(ZWebhookCreateInput.safeParse(base).success).toBe(false);
  });
});
