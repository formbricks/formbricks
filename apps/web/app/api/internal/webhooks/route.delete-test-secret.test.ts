import {
  ORG_ID,
  OTHER_WORKSPACE_ID,
  WEBHOOK_ID,
  WORKSPACE_ID,
  lastAudit,
  mocks,
  request,
  settings,
  storedWebhook,
  webhookWithoutSecret,
  workspaceWriteOn,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  InvalidInputError,
  ResourceNotFoundError,
  TooManyRequestsError,
  UnknownError,
} from "@formbricks/types/errors";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { DELETE } from "./[webhookId]/route";
import { GET as SECRET } from "./[webhookId]/secret/route";
import { POST as TEST_DELIVERY } from "./test-deliveries/route";

const remove = (id = WEBHOOK_ID) =>
  DELETE(request("DELETE", `/api/internal/webhooks/${id}`), {
    params: Promise.resolve({ webhookId: id }),
  });
const testDelivery = (body: unknown, workspaceId = WORKSPACE_ID) =>
  TEST_DELIVERY(request("POST", `/api/internal/webhooks/test-deliveries?workspaceId=${workspaceId}`, body), {
    params: Promise.resolve({}),
  });

describe("DELETE /api/internal/webhooks/{webhookId}", () => {
  test("deletes the webhook and audits what it was", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    workspaceWriteOn(WORKSPACE_ID);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(mocks.deleteWebhook).toHaveBeenCalledWith(WEBHOOK_ID);
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "deleted",
        targetType: "webhook",
        status: "success",
        organizationId: ORG_ID,
        targetId: WEBHOOK_ID,
        oldObject: { ok: true, data: webhookWithoutSecret },
      })
    );
  });

  test("answers a webhook deleted meanwhile with the uniform 403", async () => {
    mocks.deleteWebhook.mockRejectedValue(new ResourceNotFoundError("Webhook", WEBHOOK_ID));

    expect((await remove()).status).toBe(403);
  });

  test("refuses a caller who can't write to the webhook's workspace", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await remove()).status).toBe(403);
    expect(mocks.deleteWebhook).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/webhooks/test-deliveries", () => {
  const url = "https://hooks.example.com/formbricks";

  test("signs a new webhook's test with the secret it was given, and returns it", async () => {
    const response = await testDelivery({ url, secret: "whsec_tested" });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ secret: "whsec_tested" });
    workspaceWriteOn(WORKSPACE_ID);
    expect(mocks.testEndpoint).toHaveBeenCalledWith(url, "whsec_tested");
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("generates a secret for a new webhook that has none yet", async () => {
    const response = await testDelivery({ url });

    expect((await response.json()).data).toEqual({ secret: "whsec_generated" });
    expect(mocks.testEndpoint).toHaveBeenCalledWith(url, "whsec_generated");
  });

  test("signs an existing webhook's test with its stored secret, authorizing the webhook's own workspace", async () => {
    mocks.getWorkspaceIdFromWebhookId.mockResolvedValue(OTHER_WORKSPACE_ID);

    const response = await testDelivery({ url, webhookId: WEBHOOK_ID, secret: "whsec_ignored" });

    expect(response.status).toBe(200);
    workspaceWriteOn(OTHER_WORKSPACE_ID);
    expect(mocks.can).toHaveBeenCalledTimes(1);
    expect(mocks.testEndpoint).toHaveBeenCalledWith(url, "whsec_stored");
  });

  test("makes no request for a caller who can't write to the workspace", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await testDelivery({ url })).status).toBe(403);
    expect(mocks.testEndpoint).not.toHaveBeenCalled();
    expect(mocks.generateWebhookSecret).not.toHaveBeenCalled();
  });

  test("answers a missing webhook with the uniform 403 and makes no request", async () => {
    mocks.getWorkspaceIdFromWebhookId.mockRejectedValue(new ResourceNotFoundError("webhook", WEBHOOK_ID));

    expect((await testDelivery({ url, webhookId: WEBHOOK_ID })).status).toBe(403);
    expect(mocks.testEndpoint).not.toHaveBeenCalled();
  });

  test.each([
    "Webhook URL must not point to private or internal IP addresses",
    "Webhook endpoint returned a redirect, which is not allowed",
  ])("shows the endpoint test's refusal %j as a 422", async (reason) => {
    mocks.testEndpoint.mockRejectedValue(new InvalidInputError(reason));

    const response = await testDelivery({ url });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(reason);
  });

  test("answers an endpoint that didn't answer with 422 and a fixed message, keeping the transport's text out", async () => {
    mocks.testEndpoint.mockRejectedValue(
      new UnknownError("Error while fetching the URL: connect ECONNREFUSED 10.0.0.5:8080")
    );

    const response = await testDelivery({ url });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.detail).toBe("The webhook endpoint could not be reached.");
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
  });

  test("refuses a Discord webhook URL with 422 naming the URL, before calling it", async () => {
    const response = await testDelivery({ url: "https://discord.com/api/webhooks/123/abc" });
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.invalid_params).toEqual([
      { name: "url", reason: "Discord webhooks are currently not supported." },
    ]);
    expect(mocks.testEndpoint).not.toHaveBeenCalled();
  });

  test("rejects a missing URL or an unknown key with 400", async () => {
    expect((await testDelivery({})).status).toBe(400);
    expect((await testDelivery({ url, workspaceId: WORKSPACE_ID })).status).toBe(400);
    expect(mocks.testEndpoint).not.toHaveBeenCalled();
  });

  test("signs every test with the stored secret, whatever URL is under test", async () => {
    await testDelivery({ url: settings.url, webhookId: WEBHOOK_ID });
    expect(mocks.testEndpoint).toHaveBeenCalledWith(settings.url, "whsec_stored");

    mocks.testEndpoint.mockClear();
    const response = await testDelivery({ url: "https://new.example.com/hook", webhookId: WEBHOOK_ID });

    // A changed URL must still be testable: the endpoint verifies the secret deliveries carry, and a
    // workspace writer can reveal that secret anyway.
    expect(mocks.testEndpoint).toHaveBeenCalledWith("https://new.example.com/hook", "whsec_stored");
    expect((await response.json()).data.secret).toBe("whsec_stored");
    expect(mocks.generateWebhookSecret).not.toHaveBeenCalled();
  });

  test("charges the test delivery to the user's own budget", async () => {
    mocks.applyRateLimit.mockImplementation((config: unknown) =>
      config === rateLimitConfigs.actions.webhookTest
        ? Promise.reject(new TooManyRequestsError("Maximum number of requests reached"))
        : Promise.resolve(undefined)
    );

    const response = await testDelivery({ url });

    expect(response.status).toBe(429);
    expect(mocks.testEndpoint).not.toHaveBeenCalled();
  });
});

describe("GET /api/internal/webhooks/{webhookId}/secret", () => {
  const getSecret = (id = WEBHOOK_ID) =>
    SECRET(request("GET", `/api/internal/webhooks/${id}/secret`), {
      params: Promise.resolve({ webhookId: id }),
    });

  test("returns the secret to a writer who can write to its workspace", async () => {
    const response = await getSecret();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ secret: "whsec_stored" });
    workspaceWriteOn(WORKSPACE_ID);
  });

  test("refuses a caller without workspace.write and never reads the secret", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await getSecret()).status).toBe(403);
    expect(mocks.getWebhookWithSecret).not.toHaveBeenCalled();
  });

  test("answers a missing webhook with the same 403", async () => {
    mocks.getWorkspaceIdFromWebhookId.mockRejectedValue(new ResourceNotFoundError("webhook", WEBHOOK_ID));

    expect((await getSecret("clhook2222222222222222222")).status).toBe(403);
    expect(mocks.getWebhookWithSecret).not.toHaveBeenCalled();
  });

  test("answers a key without a secret with the same 403", async () => {
    mocks.getWebhookWithSecret.mockResolvedValue({ ok: true, data: { ...storedWebhook, secret: null } });

    expect((await getSecret()).status).toBe(403);
  });

  test("answers a missing webhook result with the same 403", async () => {
    mocks.getWebhookWithSecret.mockResolvedValue({ ok: false, error: { type: "not_found", details: [] } });

    expect((await getSecret()).status).toBe(403);
  });

  test("surfaces a lookup fault as a 500, not an authorization refusal", async () => {
    mocks.getWebhookWithSecret.mockResolvedValue({
      ok: false,
      error: { type: "internal_server_error", details: [] },
    });

    const response = await getSecret();

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "internal_server_error" });
  });

  test("is charged to the reveal budget before the secret is read", async () => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Maximum number of requests reached"));

    expect((await getSecret()).status).toBe(429);
    expect(mocks.getWebhookWithSecret).not.toHaveBeenCalled();
  });
});
