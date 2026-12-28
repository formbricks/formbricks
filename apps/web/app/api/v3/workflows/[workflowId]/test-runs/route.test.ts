import { USER_ID, WORKFLOW_ID, WORKSPACE_ID, mocks, post } from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";

const steps = async (response: Response) =>
  ((await response.json()) as { data: { steps: { stepId: string; status: string; detail: unknown }[] } }).data
    .steps;

describe("POST /api/v3/workflows/{workflowId}/test-runs", () => {
  test("runs the draft, not the enabled version, and answers with the branch taken", async () => {
    const response = await post({ payload: { plan: "pro", email: "ana@example.com" } });

    expect(response.status).toBe(201);
    const body = (await response.clone().json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      isDryRun: true,
      workflowVersionId: null,
      workflowVersionNumber: null,
      status: "completed",
      triggerType: "webhook",
    });
    expect(await steps(response)).toEqual([
      expect.objectContaining({
        stepId: "check",
        status: "succeeded",
        detail: { kind: "if_else", branch: "then", conditions: [{ id: "is-pro", matched: true }] },
      }),
      expect.objectContaining({
        stepId: "welcome",
        status: "succeeded",
        detail: {
          kind: "send_email",
          recipient: "ana@example.com",
          subject: "Welcome to Pro",
          brandKit: { id: "clkitretail0000000000001", name: "Retail Banking" },
        },
      }),
      expect.objectContaining({
        stepId: "crm",
        status: "succeeded",
        detail: expect.objectContaining({
          request: expect.objectContaining({
            method: "POST",
            url: "https://api.example.com/crm",
            body: '{"plan":"pro"}',
          }),
          response: { status: 201, contentType: "application/json", body: { id: "c_1" } },
          testSample: "used",
        }),
      }),
      expect.objectContaining({ stepId: "notify", status: "not_taken", detail: null }),
    ]);
    expect(mocks.db.logs.map((log) => log.stepId)).not.toContain("version-email");
  });

  test("sends nothing, calls nothing, queues nothing and bills nothing", async () => {
    await post({ payload: { plan: "pro", email: "ana@example.com" } });
    await post({ payload: { plan: "free", email: "ana@example.com" } });

    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.sendHttp).not.toHaveBeenCalled();
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(mocks.enqueueRun).not.toHaveBeenCalled();
    expect(mocks.meter).not.toHaveBeenCalled();
  });

  test("the Else branch's Don't wait request ends with what it would send, and the payload defaults to the sample", async () => {
    const response = await post({});

    expect(response.status).toBe(201);
    expect(await steps(response)).toEqual([
      expect.objectContaining({ stepId: "check", detail: expect.objectContaining({ branch: "else" }) }),
      expect.objectContaining({
        stepId: "notify",
        status: "succeeded",
        detail: expect.objectContaining({ mode: "dont_wait", delivery: null, response: null }),
      }),
      expect.objectContaining({ stepId: "welcome", status: "not_taken" }),
      expect.objectContaining({ stepId: "crm", status: "not_taken" }),
    ]);
  });

  test("is audited as testRunStarted with the run id, never the payload", async () => {
    await post({ payload: { plan: "pro", email: "ana@example.com" } });

    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "testRunStarted",
        targetType: "workflow",
        targetId: WORKFLOW_ID,
        status: "success",
      })
    );
    expect(JSON.stringify(mocks.queueAuditEvent.mock.calls)).not.toContain("ana@example.com");
  });

  test("refuses read-only access without saving or running anything", async () => {
    mocks.requireV3WorkspaceAccess.mockImplementation((_auth, _workspaceId, access: string) =>
      Promise.resolve(
        access === "read"
          ? { workspaceId: WORKSPACE_ID, organizationId: "org_1" }
          : Response.json(
              { code: "forbidden" },
              { status: 403, headers: { "Content-Type": "application/problem+json" } }
            )
      )
    );

    const response = await post({ payload: { plan: "pro", email: "ana@example.com" } });

    expect(response.status).toBe(403);
    expect(mocks.requireV3WorkspaceAccess.mock.calls[0][2]).toBe("readWrite");
    expect(mocks.db.runs.size).toBe(0);
  });

  test("refuses an unauthenticated caller", async () => {
    mocks.getSession.mockResolvedValue(null);
    mocks.authenticateRequest.mockResolvedValue(null);

    expect((await post()).status).toBe(401);
    expect(mocks.db.runs.size).toBe(0);
  });

  test("answers 429 once the caller's 30 a minute are spent, before reading anything", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) =>
      config.namespace === "api:v3:workflow-test-run"
        ? Promise.reject(new TooManyRequestsError("Maximum number of requests reached", 42))
        : Promise.resolve()
    );

    const response = await post();

    expect(response.status).toBe(429);
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ namespace: "api:v3:workflow-test-run", allowedPerInterval: 30 }),
      USER_ID
    );
    expect(mocks.db.runs.size).toBe(0);
  });

  test("a failing step fails the run, not the call", async () => {
    const response = await post({ payload: { plan: "pro", email: "not-an-address" } });

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: { status: string; steps: { stepId: string; status: string }[] };
    };
    expect(body.data.status).toBe("failed");
    expect(body.data.steps.find((step) => step.stepId === "welcome")?.status).toBe("failed");
  });
});
