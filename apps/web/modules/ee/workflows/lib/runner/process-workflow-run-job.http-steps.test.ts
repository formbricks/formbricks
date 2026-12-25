import {
  baseContext,
  baseRun,
  data,
  finalAttemptContext,
  lastRunWrite,
  makeDefinition,
  mockAdmitWorkflowRun,
  mockBuildHtml,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
  mockRecordWorkflowRunFinished,
  mockRecordWorkflowStepFailure,
  mockResponse,
  mockSendEmail,
  mockSurvey,
  mockWorkflowRunFindFirst,
  mockWorkflowRunLogCreate,
  mockWorkflowRunLogFindFirst,
  mockWorkflowRunLogUpdate,
  mockWorkflowRunLogUpdateMany,
  mockWorkflowRunUpdateMany,
  resetRunQueueMocks,
  singleAttemptContext,
} from "./__mocks__/process-workflow-run-job-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkflowHttpCallResult } from "../http-request/send-http-request";
import { createWorkflowHttpRequestDeliveryJobHandler } from "./deliver-http-request-job";
import type { WorkflowRunEffects } from "./effects";
import { createWorkflowRunJobHandler, processWorkflowRunJob } from "./process-workflow-run-job";

describe("HTTP request steps in a run (ENG-7179)", () => {
  // trigger → call (HTTP request) → send-email, whose body reads the call's response.
  const httpDefinition = (responseMode: "wait" | "dont_wait") => {
    const base = makeDefinition("email", {
      body: "<p>Customer #recall:steps.call.body.id/fallback:none#</p>",
    });
    return {
      ...base,
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "GET",
            url: "https://api.example.com/customers",
            queryParameters: [],
            headers: [],
            responseMode,
            continueOnError: false,
          },
        },
        ...base.nodes,
      ],
      edges: [
        { id: "e1", source: "trigger", target: "call" },
        { id: "e2", source: "call", target: "send-email" },
      ],
    };
  };

  const effects = {
    sendEmail: mockSendEmail,
    sendHttpRequest: vi.fn<WorkflowRunEffects["sendHttpRequest"]>(),
    enqueueHttpRequestDelivery: vi.fn<NonNullable<WorkflowRunEffects["enqueueHttpRequestDelivery"]>>(),
    createSurveyInvite: vi.fn(),
  };
  const handler = createWorkflowRunJobHandler(effects);

  const runWith = (definition: unknown) =>
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: null });
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    effects.enqueueHttpRequestDelivery.mockResolvedValue(undefined);
  });

  test("a later step reads the whole response, even past what the run log keeps", async () => {
    runWith(httpDefinition("wait"));
    // Larger than the 64 KB the log keeps, so only the in-memory copy still has `id` as a field.
    const body = JSON.stringify({ id: "c_42", padding: "x".repeat(70 * 1024) });
    effects.sendHttpRequest.mockResolvedValue({
      response: { status: 200, contentType: "application/json", bodyText: body, truncated: false },
      error: null,
      attempts: 1,
    });

    await handler(data, baseContext);

    expect(mockBuildHtml).toHaveBeenCalledWith(expect.objectContaining({ body: "<p>Customer c_42</p>" }));
    expect(lastRunWrite().data.status).toBe("completed");
  });

  test("Don't wait: the run goes on and completes while the call is still sending", async () => {
    runWith(httpDefinition("dont_wait"));

    await handler(data, baseContext);

    expect(effects.sendHttpRequest).not.toHaveBeenCalled();
    expect(effects.enqueueHttpRequestDelivery).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(lastRunWrite().data.status).toBe("completed");
    // The hand-off write leaves the row's output alone, so it never erases a claim the job already stamped.
    const handOff = mockWorkflowRunLogUpdateMany.mock.calls
      .map((call) => call[0] as { where: { stepId: string; status?: unknown }; data: object })
      .find((args) => args.where.stepId === "call" && args.where.status === "running");
    expect(handOff?.data).toEqual(expect.objectContaining({ status: "running" }));
    expect(handOff?.data).not.toHaveProperty("output");
  });

  test("a call that failed fails the run at once: the queue never sends it again", async () => {
    runWith(httpDefinition("wait"));
    effects.sendHttpRequest.mockResolvedValue({
      response: null,
      error: "The request timed out after 10 s",
      attempts: 4,
    });

    // A non-final attempt: a retryable failure would rethrow so BullMQ runs the job, and the call, again.
    await expect(handler(data, baseContext)).resolves.toBeUndefined();

    expect(effects.sendHttpRequest).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data?.steps[0]).toMatchObject({
      stepId: "call",
      status: "failed",
      error: "The request timed out after 10 s",
    });
  });

  test("a resumed run never re-sends a call that already failed, and fails with its error", async () => {
    // The job died after the step's row was written `failed` and before the run was ended.
    const definition = httpDefinition("wait");
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      status: "running",
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });
    mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
      Promise.resolve(
        where.stepId === "call"
          ? {
              stepId: "call",
              stepType: "http_request",
              status: "failed",
              input: {},
              output: { mode: "wait", status: 503, attempts: 4 },
              error: "The HTTP request was answered with status 503",
              startedAt: new Date("2026-06-09T12:01:00.000Z"),
              finishedAt: new Date("2026-06-09T12:01:40.000Z"),
            }
          : null
      )
    );

    await expect(handler(data, baseContext)).resolves.toBeUndefined();

    expect(effects.sendHttpRequest).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdateMany).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toBe("The HTTP request was answered with status 503");
  });

  test.each([
    ["the enqueue returns", false],
    ["the enqueue then reports an error", true],
  ])(
    "Don't wait: a delivery job that runs before the step returns still sends the request, and %s keeps it sent (ENG-7354)",
    async (_case, enqueueThrows) => {
      runWith(httpDefinition("dont_wait"));
      // The step's log rows as the database would hold them, so the delivery job reads what the runner wrote.
      const rows = new Map<string, Record<string, unknown>>();
      const matches = (row: Record<string, unknown>, where: { stepId: string; status?: unknown }) =>
        row.stepId === where.stepId &&
        (where.status === undefined ||
          (typeof where.status === "string"
            ? row.status === where.status
            : (where.status as { in: unknown[] }).in.includes(row.status)));
      mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
        Promise.resolve(rows.get(where.stepId) ?? null)
      );
      mockWorkflowRunLogCreate.mockImplementation(({ data: row }: { data: Record<string, unknown> }) => {
        rows.set(row.stepId as string, { output: {}, error: null, finishedAt: null, ...row });
        return Promise.resolve(row);
      });
      mockWorkflowRunLogUpdate.mockImplementation(
        ({ where, data: patch }: { where: { runId_stepId: { stepId: string } }; data: object }) => {
          const row = rows.get(where.runId_stepId.stepId);
          if (row) Object.assign(row, patch);
          return Promise.resolve(row);
        }
      );
      mockWorkflowRunLogUpdateMany.mockImplementation(
        ({ where, data: patch }: { where: { stepId: string; status?: unknown }; data: object }) => {
          const row = rows.get(where.stepId);
          if (!row || !matches(row, where)) return Promise.resolve({ count: 0 });
          Object.assign(row, patch);
          return Promise.resolve({ count: 1 });
        }
      );
      const send = vi.fn(
        (): Promise<WorkflowHttpCallResult> =>
          Promise.resolve({
            response: { status: 200, contentType: "text/plain", bodyText: "ok", truncated: false },
            error: null,
            attempts: 1,
          })
      );
      const deliver = createWorkflowHttpRequestDeliveryJobHandler({ send });
      // The earliest the job can run: a free worker slot picks it up while the step is being enqueued.
      effects.enqueueHttpRequestDelivery.mockImplementation(async (jobData) => {
        await deliver(jobData, { ...baseContext, jobName: "workflow-http-request.deliver" });
        // A queue can report an error after the job was accepted: the job's result must stand.
        if (enqueueThrows) throw new Error("Command timed out");
      });

      await handler(data, baseContext);

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ method: "GET", url: "https://api.example.com/customers" }),
        expect.anything()
      );
      expect(rows.get("call")).toMatchObject({
        status: "succeeded",
        output: { mode: "dont_wait", delivery: "sent", status: 200 },
      });
      const completion = lastRunWrite();
      expect(completion.data.status).toBe("completed");
      // The run's copy of the step follows its log row, never the enqueue error.
      const mirrored = completion.data.data?.steps.find((s) => s.stepId === "call");
      expect(mirrored).toMatchObject({ status: "succeeded" });
      expect(mirrored).not.toHaveProperty("error");
    }
  );

  test.each(["running", "failed"])(
    "a resumed run never re-sends a Don't wait call its job owns (%s), and its outcome doesn't fail the run",
    async (status) => {
      runWith(httpDefinition("dont_wait"));
      mockWorkflowRunLogFindFirst.mockImplementation(({ where }: { where: { stepId: string } }) =>
        Promise.resolve(
          where.stepId === "call"
            ? {
                stepId: "call",
                stepType: "http_request",
                status,
                input: {},
                output: { mode: "dont_wait", delivery: status === "failed" ? "failed" : "sending" },
                error: status === "failed" ? "The request timed out after 10 s" : null,
                startedAt: new Date("2026-06-09T12:01:00.000Z"),
                finishedAt: null,
              }
            : null
        )
      );

      await handler(data, baseContext);

      expect(effects.enqueueHttpRequestDelivery).not.toHaveBeenCalled();
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(lastRunWrite().data.status).toBe("completed");
    }
  );
});

describe("run outcome metrics (ENG-8220)", () => {
  const startedAt = new Date("2026-12-15T10:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "admitted", startedAt });
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: false, startedAt: null });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: null });
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
  });

  test("a completed run is counted once, live, from its first start to the completion write", async () => {
    await processWorkflowRunJob(data, baseContext);

    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [
        {
          status: "completed",
          triggerType: "response.completed",
          isDryRun: false,
          startedAt,
          finishedAt: completion.data.finishedAt,
        },
      ],
    ]);
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a completion another delivery already wrote is not counted again", async () => {
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test("a Test run is counted as one", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true, startedAt });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledTimes(1);
    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", isDryRun: true, startedAt })
    );
  });

  test("a failure on the final attempt counts the run failed once, and the failed step by its type", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await processWorkflowRunJob(data, finalAttemptContext);

    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(mockRecordWorkflowRunFinished.mock.calls).toEqual([
      [
        {
          status: "failed",
          triggerType: "response.completed",
          isDryRun: false,
          startedAt,
          finishedAt: failure.data.finishedAt,
        },
      ],
    ]);
    // The last attempt: no attempt will send it again.
    expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", false]]);
  });

  test("an earlier attempt that will be retried counts its failed step but not the run", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow("SMTP provider rejected");

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
    // A failed email never went out, and the next attempt sends it again.
    expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", true]]);
  });

  test("a Test run's failed step is not counted: it is the author trying a draft", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true, startedAt: null });
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await processWorkflowRunJob(data, singleAttemptContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", isDryRun: true })
    );
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a final failure another delivery already finalized is not counted again", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));
    mockWorkflowRunUpdateMany.mockResolvedValueOnce({ count: 0 });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });

  test("a run that fails before it was ever claimed is counted without a start", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      isDryRun: false,
      startedAt: null,
      triggerPayload: { type: "nonsense" },
    });

    await processWorkflowRunJob(data, singleAttemptContext);

    expect(mockRecordWorkflowRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", startedAt: null })
    );
    expect(mockRecordWorkflowStepFailure).not.toHaveBeenCalled();
  });

  test("a run admission failed for waiting too long is counted by the admission, not again here", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "waited_too_long" });

    await processWorkflowRunJob(data, baseContext);

    expect(mockRecordWorkflowRunFinished).not.toHaveBeenCalled();
  });
});
