import {
  baseContext,
  baseRun,
  data,
  mockAdmitWorkflowRun,
  mockBuildHtml,
  mockCapturePostHogEvent,
  mockCheckBeforeWorkflowStep,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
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
} from "./__mocks__/process-workflow-run-job-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkflowRunEffects } from "./effects";
import { createWorkflowRunJobHandler, processWorkflowRunJob } from "./process-workflow-run-job";

/** Effects whose HTTP call a test sets; email goes through the module mock. */
const effectsForLimits = () => ({
  sendEmail: mockSendEmail,
  sendHttpRequest: vi.fn<WorkflowRunEffects["sendHttpRequest"]>(),
  enqueueHttpRequestDelivery: vi.fn(),
  createSurveyInvite: vi.fn(),
});

describe("the cap per organization and the run time limit (ADR 0087, 0088)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockWorkflowRunFindFirst.mockResolvedValue(baseRun);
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

  const terminalWrites = () =>
    mockWorkflowRunUpdateMany.mock.calls.map(([args]) => args.data).filter((write) => write.status);

  test("a run over its organization's cap runs no step and goes back to wait, without using an attempt", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({
      kind: "wait",
      delayMs: 5_000,
      nextCheckAt: new Date("2026-12-04T10:00:05.000Z"),
    });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toEqual({
      putBack: "later",
      delayMs: 5_000,
    });

    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("a run that waited 24 hours ends without a step, reported once as a failure", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "waited_too_long" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockCapturePostHogEvent).toHaveBeenCalledTimes(1);
  });

  test("a Test run takes no slot under the cap: it is claimed as before", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true });

    await processWorkflowRunJob(data, baseContext);

    expect(mockAdmitWorkflowRun).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany.mock.calls[0][0]).toMatchObject({
      where: { id: baseRun.id, status: { in: ["queued"] } },
      data: { status: "running" },
    });
  });

  test("a run past its deadline fails with Run time limit reached before its next step, and is not retried", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("time_limit");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([
      expect.objectContaining({ status: "failed", error: "Run time limit reached" }),
    ]);
  });

  test("the deadline is one clock from the run's first start, passed to each check", async () => {
    const startedAt = new Date("2026-12-04T10:00:00.000Z");
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "admitted", startedAt });

    await createWorkflowRunJobHandler(effectsForLimits(), {
      organizationConcurrency: 5,
      timeLimitMs: 300_000,
      now: () => new Date("2026-12-04T10:01:00.000Z"),
    })(data, baseContext);

    expect(mockCheckBeforeWorkflowStep).toHaveBeenCalledWith(
      expect.objectContaining({
        limits: expect.objectContaining({ deadline: new Date("2026-12-04T10:05:00.000Z") }),
      })
    );
  });

  test("on a stopping server the run starts no further step and goes back to the front, still running", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("stopping");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toEqual({ putBack: "front" });

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("a run something else ended (the repair job failed it) stops at its next step without a write", async () => {
    mockCheckBeforeWorkflowStep.mockResolvedValue("not_running");

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(terminalWrites()).toEqual([]);
  });

  test("an HTTP request cut at the deadline fails its step with what happened, and the run with the time limit, not retried", async () => {
    const definition = {
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "GET",
            url: "https://api.example.com/slow",
            queryParameters: [],
            headers: [],
            body: "",
            responseMode: "wait",
            continueOnError: true,
          },
        },
      ],
      edges: [{ id: "trigger-call", source: "trigger", target: "call" }],
    };
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      triggerType: "webhook",
      triggerPayload: {
        type: "webhook",
        workspaceId: data.workspaceId,
        payload: {},
        triggeredAt: "2026-06-09T12:01:00.000Z",
      },
      workflowVersion: { definition },
      workflow: { definition, createdBy: "creator-1" },
    });
    const effects = effectsForLimits();
    effects.sendHttpRequest.mockResolvedValue({
      response: null,
      error: "The request timed out after 4 s",
      attempts: 1,
      cutAtDeadline: true,
    });

    await expect(createWorkflowRunJobHandler(effects)(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogUpdate.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: "failed",
      error:
        "Run time limit reached. The request was cut off while it waited for an answer, so it may or may not have reached its target.",
    });
    expect(terminalWrites()).toEqual([
      expect.objectContaining({ status: "failed", error: "Run time limit reached" }),
    ]);
  });
});
