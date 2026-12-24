import {
  ORG_ID,
  OTHER_WORKSPACE_ID,
  SURVEY_ID,
  USER_ID,
  WEBHOOK_ID,
  WORKSPACE_ID,
  lastAudit,
  mocks,
  request,
  settings,
  webhookWithoutSecret,
  workspaceWriteOn,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import { MAX_SEGMENT_SURVEYS } from "@formbricks/types/segment";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { PUT } from "./[webhookId]/route";
import { POST as CREATE } from "./route";

const create = (body: unknown, workspaceId = WORKSPACE_ID) =>
  CREATE(request("POST", `/api/internal/webhooks?workspaceId=${workspaceId}`, body), {
    params: Promise.resolve({}),
  });
const update = (body: unknown, id = WEBHOOK_ID) =>
  PUT(request("PUT", `/api/internal/webhooks/${id}`, body), {
    params: Promise.resolve({ webhookId: id }),
  });

const stateMutationSpent = () =>
  mocks.applyRateLimit.mock.calls.some(([config]) => config === rateLimitConfigs.actions.stateMutation);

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
