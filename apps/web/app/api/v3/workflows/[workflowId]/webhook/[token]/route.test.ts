import {
  OTHER_TOKEN,
  RUN_ID,
  VERSION_ID,
  WORKFLOW_ID,
  WORKSPACE_ID,
  call,
  mocks,
  problem,
  tokenHash,
  webhookWorkflow,
} from "./__mocks__/route-setup";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";

describe("an enabled workflow", () => {
  test("answers 202 with the queued run, which carries the payload and the caller's IP", async () => {
    const response = await call();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ runId: RUN_ID });
    expect(mocks.runCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workflowId: WORKFLOW_ID,
        workspaceId: WORKSPACE_ID,
        workflowVersionId: VERSION_ID,
        status: "queued",
        triggerType: "webhook",
        isDryRun: false,
        idempotencyKey: null,
        callerIp: "203.0.113.9",
        triggerPayload: {
          type: "webhook",
          workspaceId: WORKSPACE_ID,
          payload: { order: { id: 42 } },
          triggeredAt: expect.any(String),
        },
      }),
      select: { id: true, createdAt: true },
    });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      workflowRunId: RUN_ID,
      workflowId: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test("keeps the payload as the last call with its time and IP, never as the expected payload", async () => {
    await call();

    expect(mocks.sampleUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.sampleUpsert).toHaveBeenCalledWith({
      where: { workflowId_source: { workflowId: WORKFLOW_ID, source: "trigger_last_call" } },
      create: expect.objectContaining({
        workflowId: WORKFLOW_ID,
        workspaceId: WORKSPACE_ID,
        source: "trigger_last_call",
        sample: { order: { id: 42 } },
        lastCallerIp: "203.0.113.9",
      }),
      update: expect.objectContaining({ sample: { order: { id: 42 } }, lastCallerIp: "203.0.113.9" }),
    });
  });

  test("bills the run once, like any other run", async () => {
    await call();

    expect(mocks.meter).toHaveBeenCalledWith(
      expect.objectContaining({ stripeCustomerId: "cus_1", workflowRunId: RUN_ID })
    );
  });

  test("still answers 202 when the queue hand-off fails; the reconciler re-dispatches the run", async () => {
    mocks.dispatch.mockRejectedValue(new Error("redis down"));

    const response = await call();

    expect(response.status).toBe(202);
    expect(mocks.markDispatched).not.toHaveBeenCalled();
  });
});

describe.each(["draft", "disabled"])("a %s workflow", (status) => {
  test("answers 202 with no run and saves the sample", async () => {
    mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow({ status }));
    mocks.txWorkflowFindUnique.mockResolvedValue({ status, versions: [{ id: VERSION_ID }] });

    const response = await call();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ runId: null });
    expect(mocks.sampleUpsert).toHaveBeenCalled();
    expect(mocks.runCreate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.meter).not.toHaveBeenCalled();
  });
});

describe("a status change while the call is in flight", () => {
  test("a workflow disabled after the call was admitted starts no run", async () => {
    mocks.txWorkflowFindUnique.mockResolvedValue({ status: "disabled", versions: [{ id: VERSION_ID }] });

    const response = await call();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ runId: null });
    expect(mocks.sampleUpsert).toHaveBeenCalled();
    expect(mocks.runCreate).not.toHaveBeenCalled();
    expect(mocks.meter).not.toHaveBeenCalled();
  });

  test("a workflow archived or deleted after the call was admitted answers 404 and saves nothing", async () => {
    for (const row of [{ status: "archived", versions: [] }, null]) {
      mocks.txWorkflowFindUnique.mockResolvedValueOnce(row);

      const response = await call();

      expect(response.status).toBe(404);
    }
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });

  test("the run is pinned to the live version read in the transaction", async () => {
    const newerVersion = "cm9zr4ver000408l8abcdefgh";
    mocks.txWorkflowFindUnique.mockResolvedValue({ status: "enabled", versions: [{ id: newerVersion }] });

    await call();

    expect(mocks.runCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ workflowVersionId: newerVersion }) })
    );
  });
});

describe("Idempotency-Key", () => {
  test("a key seen before answers 200 with the earlier run and starts nothing", async () => {
    mocks.runFindUnique.mockResolvedValue({ id: RUN_ID });

    const response = await call({ headers: { "idempotency-key": "order-42" } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runId: RUN_ID });
    expect(mocks.runFindUnique).toHaveBeenCalledWith({
      where: { workflowId_idempotencyKey: { workflowId: WORKFLOW_ID, idempotencyKey: "webhook:order-42" } },
      select: { id: true },
    });
    expect(mocks.runCreate).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  test("a new key is stored on the run, in its own key space", async () => {
    await call({ headers: { "idempotency-key": "order-43" } });

    expect(mocks.runCreate.mock.calls[0][0].data.idempotencyKey).toBe("webhook:order-43");
  });

  test("a concurrent call with the same key that wins the race is returned with 200", async () => {
    mocks.runCreate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test" })
    );
    mocks.runFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: RUN_ID });

    const response = await call({ headers: { "idempotency-key": "order-44" } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runId: RUN_ID });
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  test("a key over 255 characters answers 400", async () => {
    const response = await call({ headers: { "idempotency-key": "k".repeat(256) } });

    expect(response.status).toBe(400);
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });
});

describe("archived, unknown or regenerated token", () => {
  const cases: Array<[string, () => void, Parameters<typeof call>[0]?]> = [
    [
      "an archived workflow",
      () => mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow({ status: "archived" })),
    ],
    ["an unknown workflow", () => mocks.workflowFindUnique.mockResolvedValue(null)],
    ["a wrong token", () => undefined, { token: OTHER_TOKEN }],
    [
      "a regenerated token",
      () =>
        mocks.workflowFindUnique.mockResolvedValue(
          webhookWorkflow({ webhookTokenHash: tokenHash(OTHER_TOKEN) })
        ),
    ],
    [
      "a workflow whose trigger is no longer a Webhook trigger",
      () =>
        mocks.workflowFindUnique.mockResolvedValue(
          webhookWorkflow({ definition: { trigger: { triggerType: "response.completed" } } })
        ),
    ],
    [
      "a workflow without a token",
      () => mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow({ webhookTokenHash: null })),
    ],
    ["an id that is not a workflow id", () => undefined, { workflowId: "not-a-cuid" }],
  ];

  test.each(cases)("%s answers the same 404", async (_label, arrange, options) => {
    const reference = await problem(await call({ token: OTHER_TOKEN }));
    vi.clearAllMocks();
    mocks.applyRateLimit.mockResolvedValue({ allowed: true });
    mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow());
    arrange();

    const response = await call(options);

    expect(response.status).toBe(404);
    const body = await problem(response);
    // Identical in every case, apart from the request path, which carries the caller's own id.
    expect({ ...body, instance: undefined }).toEqual({ ...reference, instance: undefined });
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
    expect(mocks.runCreate).not.toHaveBeenCalled();
  });

  // The route opts out of the cross-origin check for pre-login writes: the path token is its only
  // credential, so a browser's cross-site POST reaches the token check like a server's call does.
  test("a cross-site browser POST reaches the token check: 404 for a wrong token, 202 for the right one", async () => {
    const crossSite = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };

    expect((await call({ token: OTHER_TOKEN, headers: crossSite })).status).toBe(404);
    expect((await call({ headers: crossSite })).status).toBe(202);
  });

  test("a regenerated token stops working at once, even on a body that would otherwise fail", async () => {
    mocks.workflowFindUnique.mockResolvedValue(webhookWorkflow({ webhookTokenHash: tokenHash(OTHER_TOKEN) }));

    const response = await call({ body: "[not json", headers: { "x-forwarded-proto": "http" } });

    expect(response.status).toBe(404);
  });
});

describe("body", () => {
  test.each([
    ["malformed JSON", "{not json"],
    ["a list", "[1,2,3]"],
    ["a string", '"hello"'],
    ["nesting deeper than ten levels", `${'{"a":'.repeat(11)}1${"}".repeat(11)}`],
    ["a NUL character, which Postgres can't store", String.raw`{"a":"\u0000","b":1}`],
  ])("answers 400 for %s, without echoing it", async (_label, body) => {
    const response = await call({ body: body.replace("1", '"echo-me-not"') });

    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("echo-me-not");
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });

  test("answers 413 for a body over 100 KB", async () => {
    const response = await call({ body: JSON.stringify({ text: "x".repeat(100 * 1024) }) });

    expect(response.status).toBe(413);
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });

  test("answers 413 for an over-size body sent without a Content-Length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"text":"'));
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(new TextEncoder().encode('"}'));
        controller.close();
      },
    });

    const response = await call({ body: stream });

    expect(response.status).toBe(413);
  });

  test("answers 415 for a body that is not application/json", async () => {
    const response = await call({ headers: { "content-type": "text/plain" } });

    expect(response.status).toBe(415);
    expect(mocks.sampleUpsert).not.toHaveBeenCalled();
  });

  test("accepts application/json with a charset", async () => {
    const response = await call({ headers: { "content-type": "application/json; charset=utf-8" } });

    expect(response.status).toBe(202);
  });
});
