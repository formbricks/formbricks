import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
  UnknownError,
} from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { DELETE, PUT } from "./[webhookId]/route";
import { GET as SECRET } from "./[webhookId]/secret/route";
import { POST as CREATE } from "./route";
import { POST as TEST_DELIVERY } from "./test-deliveries/route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  capturePostHogEvent: vi.fn(),
  assertAttachable: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getOrganizationIdFromWebhookId: vi.fn(),
  getWorkspaceIdFromWebhookId: vi.fn(),
  getWebhook: vi.fn(),
  getWebhookWithSecret: vi.fn(),
  createWebhook: vi.fn(),
  updateWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  testEndpoint: vi.fn(),
  generateWebhookSecret: vi.fn(),
  queueAuditEvent: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/crypto", () => ({ generateWebhookSecret: mocks.generateWebhookSecret }));
vi.mock("@/lib/survey/visibility/outbound", () => ({
  assertNewlyAttachedSurveysAttachable: mocks.assertAttachable,
}));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getOrganizationIdFromWebhookId: mocks.getOrganizationIdFromWebhookId,
  getWorkspaceIdFromWebhookId: mocks.getWorkspaceIdFromWebhookId,
}));
vi.mock("@/modules/api/v2/management/webhooks/[webhookId]/lib/webhook", () => ({
  getWebhook: mocks.getWebhook,
  getWebhookWithSecret: mocks.getWebhookWithSecret,
}));
vi.mock("@/modules/integrations/webhooks/lib/webhook", () => ({
  createWebhook: mocks.createWebhook,
  updateWebhook: mocks.updateWebhook,
  deleteWebhook: mocks.deleteWebhook,
  testEndpoint: mocks.testEndpoint,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
const USER_ID = "cluser1111111111111111111";
const WEBHOOK_ID = "clhook1111111111111111111";
const SURVEY_ID = "clsurv1111111111111111111";

const settings = {
  name: "Orders",
  url: "https://hooks.example.com/formbricks",
  source: "user",
  triggers: ["responseFinished"],
  surveyIds: [SURVEY_ID],
};

const storedWebhook = {
  id: WEBHOOK_ID,
  ...settings,
  workspaceId: WORKSPACE_ID,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  secret: "whsec_stored",
};
const { secret: _storedSecret, ...webhookWithoutSecret } = storedWebhook;

const request = (method: string, path: string, body?: unknown, headers = SAME_ORIGIN_HEADERS) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(headers as Record<string, string>) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const create = (body: unknown, workspaceId = WORKSPACE_ID) =>
  CREATE(request("POST", `/api/internal/webhooks?workspaceId=${workspaceId}`, body), {
    params: Promise.resolve({}),
  });
const update = (body: unknown, id = WEBHOOK_ID) =>
  PUT(request("PUT", `/api/internal/webhooks/${id}`, body), {
    params: Promise.resolve({ webhookId: id }),
  });
const remove = (id = WEBHOOK_ID) =>
  DELETE(request("DELETE", `/api/internal/webhooks/${id}`), {
    params: Promise.resolve({ webhookId: id }),
  });
const testDelivery = (body: unknown, workspaceId = WORKSPACE_ID) =>
  TEST_DELIVERY(request("POST", `/api/internal/webhooks/test-deliveries?workspaceId=${workspaceId}`, body), {
    params: Promise.resolve({}),
  });

const stateMutationSpent = () =>
  mocks.applyRateLimit.mock.calls.some(([config]) => config === rateLimitConfigs.actions.stateMutation);
const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];
const workspaceWriteOn = (workspaceId: string) =>
  expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.write", {
    type: "workspace",
    id: workspaceId,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.assertAttachable.mockResolvedValue(undefined);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getOrganizationIdFromWebhookId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceIdFromWebhookId.mockResolvedValue(WORKSPACE_ID);
  mocks.getWebhook.mockResolvedValue({ ok: true, data: webhookWithoutSecret });
  mocks.getWebhookWithSecret.mockResolvedValue({ ok: true, data: storedWebhook });
  mocks.createWebhook.mockResolvedValue(storedWebhook);
  mocks.updateWebhook.mockResolvedValue(true);
  mocks.deleteWebhook.mockResolvedValue(true);
  mocks.testEndpoint.mockResolvedValue(true);
  mocks.generateWebhookSecret.mockReturnValue("whsec_generated");
});

describe("POST /api/internal/webhooks", () => {
  test("creates the webhook with the tested secret, returns that secret once, and audits and tracks it", async () => {
    const response = await create({ ...settings, secret: "whsec_tested" });

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({
      id: WEBHOOK_ID,
      name: "Orders",
      url: settings.url,
      source: "user",
      workspaceId: WORKSPACE_ID,
      triggers: ["responseFinished"],
      surveyIds: [SURVEY_ID],
      secret: "whsec_stored",
    });
    workspaceWriteOn(WORKSPACE_ID);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    expect(mocks.assertAttachable).toHaveBeenCalledWith(WORKSPACE_ID, [SURVEY_ID]);
    expect(mocks.createWebhook).toHaveBeenCalledWith(WORKSPACE_ID, settings, "whsec_tested");
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "integration_connected",
      { integration_type: "webhook", organization_id: ORG_ID, workspace_id: WORKSPACE_ID },
      { organizationId: ORG_ID, workspaceId: WORKSPACE_ID }
    );
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "created",
        targetType: "webhook",
        status: "success",
        organizationId: ORG_ID,
        targetId: WEBHOOK_ID,
        newObject: settings,
      })
    );
  });

  test("refuses a caller who can't write to the workspace before spending its budget", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await create(settings);

    expect(response.status).toBe(403);
    expect(stateMutationSpent()).toBe(false);
    expect(mocks.createWebhook).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(expect.objectContaining({ status: "failure", organizationId: ORG_ID }));
  });

  test("answers a missing workspace with the same 403", async () => {
    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );

    const response = await create(settings);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("answers a spent budget with 429", async () => {
    mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Too many requests", 60));

    expect((await create(settings)).status).toBe(429);
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("refuses a newly attached survey that isn't workspace-visible, with the guard's reason", async () => {
    mocks.assertAttachable.mockRejectedValue(new OperationNotAllowedError("restricted survey"));

    const response = await create(settings);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("restricted survey");
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("refuses a survey of another workspace with the generic 403, and stores nothing (ENG-7147)", async () => {
    mocks.assertAttachable.mockRejectedValue(new ResourceNotFoundError("Survey", null));

    const response = await create(settings);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("shows the URL validator's reason as a 422", async () => {
    mocks.createWebhook.mockRejectedValue(
      new InvalidInputError("Webhook URL must not point to private or internal IP addresses")
    );

    const response = await create(settings);

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe(
      "Webhook URL must not point to private or internal IP addresses"
    );
  });

  test("refuses a Discord webhook URL with 422 naming the URL, and creates nothing", async () => {
    const response = await create({ ...settings, url: "https://discord.com/api/webhooks/123/abc" });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Discord webhooks are currently not supported.");
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("keeps a database failure's message out of the response", async () => {
    mocks.createWebhook.mockRejectedValue(new DatabaseError("relation webhook constraint xyz"));

    const response = await create(settings);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("constraint");
  });

  test.each([
    ["an unknown key", { ...settings, workspaceId: WORKSPACE_ID }],
    ["no trigger", { ...settings, triggers: [] }],
    ["an over-long name", { ...settings, name: "n".repeat(256) }],
    ["an over-long URL", { ...settings, url: `https://example.com/${"a".repeat(4096)}` }],
    ["an over-long secret", { ...settings, secret: "s".repeat(1025) }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test(`takes ${MAX_SEGMENT_SURVEYS} surveys and answers 400 naming the list past it`, async () => {
    const surveyIds = (n: number) =>
      Array.from({ length: n }, (_, i) => `clsurv${String(i).padStart(19, "0")}`);

    expect((await create({ ...settings, surveyIds: surveyIds(MAX_SEGMENT_SURVEYS) })).status).not.toBe(400);

    mocks.createWebhook.mockClear();
    const response = await create({ ...settings, surveyIds: surveyIds(MAX_SEGMENT_SURVEYS + 1) });
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: "surveyIds" })]);
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });

  test("refuses a cross-origin request", async () => {
    const response = await CREATE(
      request("POST", `/api/internal/webhooks?workspaceId=${WORKSPACE_ID}`, settings, {
        Origin: "https://evil.example",
      } as never),
      { params: Promise.resolve({}) }
    );

    expect(response.status).toBe(403);
    expect(mocks.createWebhook).not.toHaveBeenCalled();
  });
});

describe("PUT /api/internal/webhooks/{webhookId}", () => {
  const tx = { survey: {} };
  /** The service as it runs: the guard sees the row read under the save's lock, then the write happens. */
  const saveWithStoredRow = (stored: { workspaceId: string; surveyIds: string[] }) =>
    mocks.updateWebhook.mockImplementation(
      async (_id: string, _body: unknown, guard: (t: unknown, s: typeof stored) => Promise<void>) => {
        await guard(tx, stored);
        return true;
      }
    );

  test("authorizes the webhook's own workspace, guards only new surveys and audits before and after", async () => {
    mocks.getWebhook
      .mockResolvedValueOnce({
        ok: true,
        data: { ...webhookWithoutSecret, surveyIds: ["clold1111111111111111111"] },
      })
      .mockResolvedValueOnce({ ok: true, data: webhookWithoutSecret });

    saveWithStoredRow({ workspaceId: WORKSPACE_ID, surveyIds: ["cllocked111111111111111"] });

    const response = await update(settings);

    expect(response.status).toBe(204);
    workspaceWriteOn(WORKSPACE_ID);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, WORKSPACE_ID);
    // The baseline is the locked row's ids, not the snapshot read for the audit log before the save.
    expect(mocks.assertAttachable).toHaveBeenCalledWith(
      WORKSPACE_ID,
      [SURVEY_ID],
      ["cllocked111111111111111"],
      tx
    );
    expect(mocks.updateWebhook).toHaveBeenCalledWith(WEBHOOK_ID, settings, expect.any(Function));
    expect(lastAudit()).toEqual(
      expect.objectContaining({
        action: "updated",
        targetType: "webhook",
        status: "success",
        organizationId: ORG_ID,
        targetId: WEBHOOK_ID,
        oldObject: { ok: true, data: { ...webhookWithoutSecret, surveyIds: ["clold1111111111111111111"] } },
        newObject: { ok: true, data: webhookWithoutSecret },
      })
    );
  });

  test("answers a missing webhook with the uniform 403, audited against it", async () => {
    mocks.getOrganizationIdFromWebhookId.mockRejectedValue(new ResourceNotFoundError("webhook", WEBHOOK_ID));

    const response = await update(settings);

    expect(response.status).toBe(403);
    expect(mocks.can).not.toHaveBeenCalled();
    expect(mocks.updateWebhook).not.toHaveBeenCalled();
    expect(lastAudit()).toEqual(expect.objectContaining({ status: "failure", targetId: WEBHOOK_ID }));
  });

  test("checks new surveys against the stored webhook's workspace and refuses a foreign one (ENG-7147)", async () => {
    mocks.getWorkspaceIdFromWebhookId.mockResolvedValue(OTHER_WORKSPACE_ID);
    saveWithStoredRow({ workspaceId: OTHER_WORKSPACE_ID, surveyIds: [] });
    mocks.assertAttachable.mockRejectedValue(new ResourceNotFoundError("Survey", null));

    const response = await update(settings);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
    expect(mocks.assertAttachable).toHaveBeenCalledWith(OTHER_WORKSPACE_ID, [SURVEY_ID], [], tx);
  });

  test("answers a webhook deleted before the save locked it with the uniform 403", async () => {
    mocks.updateWebhook.mockRejectedValue(new ResourceNotFoundError("Webhook", WEBHOOK_ID));

    const response = await update(settings);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("You are not authorized to access this resource");
  });

  test("refuses a caller who can't write to the webhook's workspace", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await update(settings)).status).toBe(403);
    expect(stateMutationSpent()).toBe(false);
    expect(mocks.updateWebhook).not.toHaveBeenCalled();
  });

  test("shows the URL validator's reason as a 422", async () => {
    mocks.updateWebhook.mockRejectedValue(
      new InvalidInputError("Webhook URL must use HTTPS or HTTP protocol")
    );

    const response = await update(settings);

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toBe("Webhook URL must use HTTPS or HTTP protocol");
  });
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
