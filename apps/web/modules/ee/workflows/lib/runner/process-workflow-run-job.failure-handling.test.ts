import {
  baseContext,
  baseRun,
  data,
  executableDefinition,
  existingStepLog,
  finalAttemptContext,
  lastRunWrite,
  makeDefinition,
  mockAdmitWorkflowRun,
  mockBuildHtml,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
  mockLoggerError,
  mockLoggerWarn,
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
  runBrandKit,
  singleAttemptContext,
  writtenStatuses,
} from "./__mocks__/process-workflow-run-job-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { processWorkflowRunJob } from "./process-workflow-run-job";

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

  describe("If/else", () => {
    const emailNode = (id: string, subject: string, body = "<p>Hi</p>") => ({
      id,
      type: "action",
      actionType: "send_email",
      config: {
        to: "email",
        from: "noreply@example.com",
        replyTo: [],
        subject,
        body,
        attachResponseData: false,
      },
    });

    // trigger → check → then: then-email | else: else-email
    const branchingDefinition = (condition: Record<string, unknown>, thenBody?: string) => ({
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: executableDefinition.trigger,
      nodes: [
        {
          id: "check",
          type: "if_else",
          config: { condition: { id: "group", connector: "and", conditions: [condition] } },
        },
        emailNode("then-email", "Then", thenBody),
        emailNode("else-email", "Else"),
      ],
      edges: [
        { id: "e1", source: "trigger", target: "check" },
        { id: "e2", source: "check", target: "then-email", sourceHandle: "then" },
        { id: "e3", source: "check", target: "else-email", sourceHandle: "else" },
      ],
    });

    const runWith = (definition: unknown) =>
      mockWorkflowRunFindFirst.mockResolvedValue({
        ...baseRun,
        workflowVersion: { definition },
        workflow: { createdBy: "creator-1", definition },
      });

    const scoreAbove8 = (operator: string) => ({
      id: "c1",
      left: { path: "response.score" },
      operator,
      right: 8,
    });

    test("takes the Then branch when the conditions hold, with survey operator names", async () => {
      // A number sent as text compares as a number, as in survey logic.
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: "9" } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Then");

      const completion = lastRunWrite();
      expect(completion.data.status).toBe("completed");
      expect(completion.data.data?.steps.map((step) => step.stepId)).toEqual(["check", "then-email"]);
      expect(completion.data.data?.steps[0]).toMatchObject({
        stepType: "if_else",
        status: "succeeded",
        output: { branch: "then", matched: true, conditions: [{ id: "c1", matched: true }] },
      });
      // The If/else is recorded like any step, so run detail and resume see it.
      expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ stepId: "check", sequence: 1 }) })
      );
      expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ stepId: "then-email", sequence: 2 }) })
      );
    });

    test("records the steps on the branch not taken, for run detail", async () => {
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 9 } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));

      await processWorkflowRunJob(data, baseContext);

      const completion = lastRunWrite();
      expect(completion.data.data?.notTaken).toEqual([{ stepId: "else-email", stepType: "send_email" }]);
    });

    test("takes the Else branch with the legacy operator names", async () => {
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 5 } });
      runWith(branchingDefinition(scoreAbove8("greaterThan")));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test("a missing Variable is not set, so a presence check takes Else", async () => {
      runWith(branchingDefinition({ id: "c1", left: { path: "response.nope" }, operator: "isSet" }));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test.each([
      ["contains", "Else"],
      ["doesNotContain", "Then"],
      ["notContains", "Then"],
    ])("routes a missing Variable with %s to %s", async (operator, subject) => {
      runWith(branchingDefinition({ id: "c1", left: { path: "response.nope" }, operator, right: "def" }));

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe(subject);
    });

    test("resumes an If/else from its log instead of deciding again", async () => {
      // The response changed since the first attempt took Else; the run must stay on Else.
      mockGetResponse.mockResolvedValue({ ...mockResponse, data: { ...mockResponse.data, score: 9 } });
      runWith(branchingDefinition(scoreAbove8("isGreaterThan")));
      mockWorkflowRunLogFindFirst.mockImplementation(async ({ where }: { where: { stepId: string } }) =>
        where.stepId === "check"
          ? existingStepLog("succeeded", {
              stepId: "check",
              stepType: "if_else",
              output: { branch: "else", matched: false, conditions: [] },
            })
          : null
      );

      await processWorkflowRunJob(data, baseContext);

      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail.mock.calls[0][0].subject).toBe("Else");
    });

    test("an email body can use a response answer through a Variable path", async () => {
      runWith(
        branchingDefinition(
          { id: "c1", left: { path: "response.email" }, operator: "isSet" },
          "<p>#recall:response.name/fallback:there#</p>"
        )
      );

      await processWorkflowRunJob(data, baseContext);

      // Response answers go to survey recall as bare question ids.
      expect(mockBuildHtml).toHaveBeenCalledWith(
        expect.objectContaining({ body: "<p>#recall:name/fallback:there#</p>" })
      );
    });

    test("an If/else's branch is not a Variable: a body reading it is not executable", async () => {
      runWith(
        branchingDefinition(
          { id: "c1", left: { path: "response.email" }, operator: "isSet" },
          "<p>#recall:steps.check.branch/fallback:x#</p>"
        )
      );

      await processWorkflowRunJob(data, finalAttemptContext);

      expect(mockSendEmail).not.toHaveBeenCalled();
    });
  });

  test("marks the run failed for an invalid / non-executable definition (final attempt)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: { not: "a workflow" } },
      workflow: { definition: { not: "a workflow" } },
    });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
  });

  test("sanitizes control characters out of the subject before sending", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("email", { subject: "Hi\r\nBcc: evil@example.com" }) },
      workflow: {
        createdBy: "creator-1",
        definition: makeDefinition("email", { subject: "Hi\r\nBcc: evil@example.com" }),
      },
    });

    await processWorkflowRunJob(data, baseContext);

    const sendArgs = mockSendEmail.mock.calls[0][0];
    expect(sendArgs.subject).toBe("HiBcc: evil@example.com");
    expect(sendArgs.subject).not.toContain("\r");
    expect(sendArgs.subject).not.toContain("\n");
  });

  test("swallows the failure on the final attempt after recording it", async () => {
    mockSendEmail.mockRejectedValue(new Error("SMTP provider rejected the message"));

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job failed after final attempt"
    );
  });

  test("rethrows a transient DB pool exhaustion so BullMQ retries (no failed status persisted)", async () => {
    mockAdmitWorkflowRun.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    await expect(processWorkflowRunJob(data, baseContext)).rejects.toThrow(/connection pool/i);

    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job hit database pool exhaustion; will retry"
    );
    const statuses = writtenStatuses();
    expect(statuses).not.toContain("failed");
  });

  test("maxAttempts:1 — pool exhaustion on the only attempt records failed (never stuck running)", async () => {
    // The real prod config: attempts:1, so the first attempt is also the final one. A pool-exhaustion
    // here must be recorded terminal `failed`, not rethrown into the void leaving the run `running`.
    mockAdmitWorkflowRun.mockRejectedValue(
      new Error("Timed out fetching a new connection from the connection pool")
    );

    // Swallowed on the final attempt (no rethrow into BullMQ with nothing left to retry).
    await expect(processWorkflowRunJob(data, singleAttemptContext)).resolves.toBeUndefined();

    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.finishedAt).toBeInstanceOf(Date);
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Workflow run job failed after final attempt"
    );
  });

  describe("a Webhook run emailing a payload address (ENG-7180)", () => {
    const webhookDefinition = {
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "send-email",
          type: "action",
          actionType: "send_email",
          config: {
            to: { type: "variable", ref: "payload.customer.email" },
            from: "noreply@example.com",
            replyTo: [],
            subject: "How was your call?",
            body: "<p>Thanks for calling.</p>",
            attachResponseData: false,
          },
        },
      ],
      edges: [{ id: "trigger-send-email", source: "trigger", target: "send-email" }],
    };
    const webhookRun = (customer: Record<string, unknown>) => ({
      ...baseRun,
      triggerType: "webhook",
      triggerPayload: {
        type: "webhook",
        workspaceId: data.workspaceId,
        payload: { customer, call: { id: "K-771" } },
        triggeredAt: "2026-11-13T12:01:00.000Z",
      },
      workflowVersion: { definition: webhookDefinition },
      workflow: { definition: webhookDefinition, createdBy: "creator-1" },
    });

    test("emails the payload address, recording the recipient and no body", async () => {
      mockWorkflowRunFindFirst.mockResolvedValue(webhookRun({ email: "lena@example.com" }));

      await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

      expect(mockGetResponse).not.toHaveBeenCalled();
      expect(mockSendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "lena@example.com",
          rateLimit: expect.objectContaining({ workflowId: data.workflowId, externalRecipient: true }),
        })
      );
      const completion = lastRunWrite();
      expect(completion.data.status).toBe("completed");
      expect(completion.data.data?.steps[0].output).toEqual({
        messageId: expect.any(String),
        provider: "smtp",
        recipient: "lena@example.com",
        brandKit: runBrandKit,
      });
    });

    test("an invalid payload address fails the run at once, with no retry left to the queue", async () => {
      mockWorkflowRunFindFirst.mockResolvedValue(webhookRun({ email: "not-an-address" }));

      // A non-final attempt: a retryable failure would rethrow so BullMQ retries.
      await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

      expect(mockSendEmail).not.toHaveBeenCalled();
      const failure = lastRunWrite();
      expect(failure.data.status).toBe("failed");
      expect(failure.data.data?.steps[0]).toMatchObject({
        status: "failed",
        error: "Recipient payload.customer.email is not a valid email address",
      });
      // Counted as a step failure no attempt will retry, though attempts are left (ENG-8220).
      expect(mockRecordWorkflowStepFailure.mock.calls).toEqual([["send_email", false]]);
    });
  });
});
