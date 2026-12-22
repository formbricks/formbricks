import {
  baseContext,
  baseRun,
  data,
  executableDefinition,
  existingStepLog,
  finalAttemptContext,
  lastRunWrite,
  mockAdmitWorkflowRun,
  mockBuildHtml,
  mockCapturePostHogEvent,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
  mockLoggerInfo,
  mockLoggerWarn,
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
  writtenStatuses,
} from "./__mocks__/process-workflow-run-job-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { processWorkflowRunJob } from "./process-workflow-run-job";

const makeP2002 = (): Error =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });

describe("processWorkflowRunJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRunQueueMocks();
    mockWorkflowRunFindFirst.mockResolvedValue(baseRun);
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });
    // No prior step log by default → the step gets claimed via create({status:"running"}) then sent.
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdate.mockResolvedValue(undefined);
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });
    mockSendEmail.mockResolvedValue(true);
    mockBuildHtml.mockResolvedValue("<html>branded</html>");
    mockGetResponse.mockResolvedValue(mockResponse);
    mockGetSurvey.mockResolvedValue(mockSurvey);
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org1", whitelabel: { logoUrl: "logo.png" } });
    // Recipient allowlist (ENG-2029): the literal addresses the send tests target are org members.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com", "jane@example.com"]));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("fails the run when the survey belongs to another workspace (final attempt → failed)", async () => {
    mockGetSurvey.mockResolvedValue({ ...mockSurvey, workspaceId: "cm9zr4wsp000000000foreign" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/does not belong to workspace/);
  });

  test("fails the run when the response belongs to another survey (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue({ ...mockResponse, surveyId: "cm9zr4mps00000000foreign" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/does not belong to survey/);
  });

  test("returns without double-processing when the queued -> running claim loses the race", async () => {
    mockAdmitWorkflowRun.mockResolvedValue({ kind: "not_claimable" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run already claimed by another delivery; skipping"
    );
  });

  test("falls back to the workflow definition when no version snapshot exists", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, workflowVersion: null });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  test("runs the draft a Test run saved, not the workflow's current definition", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      isDryRun: true,
      workflowVersion: null,
      testRunDefinition: executableDefinition,
      // The draft changed after the Test run was saved; the saved one is what runs.
      workflow: { definition: { not: "executable" }, createdBy: "creator-1" },
    });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  test("resume: does NOT re-send a step that already has a succeeded log", async () => {
    // Retry of a run mid-flight: run already `running`, its only step already `succeeded`.
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("succeeded"));

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    // No claim create and no re-update for an already-succeeded step.
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).not.toHaveBeenCalled();
    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data?.steps[0]).toMatchObject({
      stepId: "send-email",
      status: "succeeded",
      output: { provider: "smtp", messageId: "<deadbeef@example.com>" },
    });
  });

  test("retry of a failed send: claims the failed row and re-sends (it never went out)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("failed", { error: "prev SMTP error" }));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // Claimed the failed row via updateMany (failed→running), then re-sent, then updated to succeeded.
    expect(mockWorkflowRunLogUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: baseRun.id, stepId: "send-email", status: { in: ["failed", "pending", "skipped"] } },
        data: expect.objectContaining({ status: "running" }),
      })
    );
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data?.steps[0]).toMatchObject({ status: "succeeded" });
  });

  test("a rate-limited send is recorded as skipped and completes the run, not as a failure", async () => {
    mockSendEmail.mockRejectedValue(new TooManyRequestsError("Maximum number of requests reached"));
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // The step says why it did not send, and it is not a `failed` row: no error trace, no run failure.
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "skipped",
          error: null,
          output: { reason: "email_rate_limited" },
        }),
      })
    );
    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data?.steps[0]).toMatchObject({ status: "skipped" });
    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("retry of a throttled step: claims the skipped row and re-sends (it never went out)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("skipped"));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 1 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockWorkflowRunLogUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: baseRun.id, stepId: "send-email", status: { in: ["failed", "pending", "skipped"] } },
        data: expect.objectContaining({ status: "running" }),
      })
    );
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data?.steps[0]).toMatchObject({ status: "succeeded" });
  });

  test("crash-mid-send / concurrent: a running row → bail (no send, run left running, NOT finalized)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("running"));

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // At-most-once: never re-send a step already claimed (running). And bail: never finalize a run the
    // owner still holds — no completed/failed write, so it's left `running` for the owner to finish.
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdateMany).not.toHaveBeenCalled();
    const runStatuses = writtenStatuses();
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step already in-flight (running); another delivery owns this run — bailing"
    );
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run owned by another delivery; leaving it running without finalizing"
    );
  });

  test("concurrent claim lost (create P2002): bail, no send, run not finalized", async () => {
    // No row on first read → attempt create → a concurrent worker created it first (P2002) → bail.
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(null);
    mockWorkflowRunLogCreate.mockRejectedValueOnce(makeP2002());

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const runStatuses = writtenStatuses();
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step claim lost to a concurrent delivery — bailing"
    );
  });

  test("concurrent claim lost (failed row, updateMany count 0): bail, no send, run not finalized", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "running" });
    mockWorkflowRunUpdateMany.mockResolvedValue({ count: 0 });
    mockWorkflowRunLogFindFirst.mockResolvedValue(existingStepLog("failed"));
    mockWorkflowRunLogUpdateMany.mockResolvedValue({ count: 0 });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogCreate).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "send-email" }),
      "Workflow step claim lost to a concurrent delivery — bailing"
    );
    const runStatuses = writtenStatuses();
    expect(runStatuses).not.toContain("completed");
    expect(runStatuses).not.toContain("failed");
  });

  test("keeps the run non-terminal and rethrows on a non-final attempt when SMTP is not configured", async () => {
    mockSendEmail.mockResolvedValue(false);

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/SMTP is not configured/);

    const statuses = writtenStatuses();
    expect(statuses).not.toContain("failed");
  });

  test("marks the run failed on the final attempt when SMTP is not configured (sendEmail returns false)", async () => {
    mockSendEmail.mockResolvedValue(false);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/SMTP is not configured/);
    expect(failure.data.data?.steps[0]).toMatchObject({ status: "failed" });
  });

  test("keeps the run non-terminal and rethrows on a non-final attempt when sendEmail throws", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/SMTP provider rejected/);

    const statuses = writtenStatuses();
    expect(statuses).not.toContain("failed");
  });

  test("marks the run failed on the final attempt when sendEmail throws", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data?.steps[0]).toMatchObject({
      status: "failed",
      error: "SMTP provider rejected the message",
    });
  });

  test("reports one workflow_run_failed with the failed step on the final attempt (ENG-2851)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message for jane@example.com"));
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org_1" });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockCapturePostHogEvent).toHaveBeenCalledTimes(1);
    const [distinctId, event, properties, groups] = mockCapturePostHogEvent.mock.calls[0];
    expect(distinctId).toBe("org_1");
    expect(event).toBe("workflow_run_failed");
    expect(properties).toEqual({
      workflow_id: data.workflowId,
      workspace_id: data.workspaceId,
      organization_id: "org_1",
      run_id: baseRun.id,
      trigger_type: "response.completed",
      failed_step_type: "send_email",
      error_kind: "step_failed",
      attempt: finalAttemptContext.attempt,
    });
    // The message can name a recipient, so it never travels; only the coarse kind does.
    expect(JSON.stringify(properties)).not.toContain("jane@example.com");
    expect(groups).toEqual({ organizationId: "org_1", workspaceId: data.workspaceId });
  });

  test("does not report a failure on a non-final attempt (retries must not inflate the rate)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(
      "SMTP provider rejected the message"
    );

    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("does not report a failure when another delivery already finalized the run (0-row terminal write)", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));
    mockGetOrganizationByWorkspaceId.mockResolvedValue({ id: "org_1" });
    // The claim is the admission's; this delivery's terminal write loses.
    mockWorkflowRunUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });

  test("does not report a Test run's failure: it is not a workflow failing in production", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, isDryRun: true });
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(lastRunWrite().data.status).toBe("failed");
    expect(mockCapturePostHogEvent).not.toHaveBeenCalled();
  });
});
