import {
  baseContext,
  baseRun,
  data,
  finalAttemptContext,
  lastRunWrite,
  makeDefinition,
  mockBuildHtml,
  mockGetOrganizationByWorkspaceId,
  mockGetResponse,
  mockGetSurvey,
  mockGetWorkspaceMemberEmails,
  mockLoggerError,
  mockLoggerInfo,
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
  runEmailStyle,
  triggerPayload,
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

  test("loads the run scoped to the job's workspace", async () => {
    await processWorkflowRunJob(data, baseContext);

    expect(mockWorkflowRunFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: data.workflowRunId, workspaceId: data.workspaceId },
      })
    );
  });

  test("executes a send_email run end-to-end (Follow-Ups parity) and completes it", async () => {
    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    // Survey + response + org loaded once for the run.
    // With the survey invite it came from, which a run reads as `response.inviteId` (ADR 0089).
    expect(mockGetResponse).toHaveBeenCalledWith(triggerPayload.responseId, { withInviteId: true });
    expect(mockGetSurvey).toHaveBeenCalledWith(triggerPayload.surveyId);
    expect(mockGetOrganizationByWorkspaceId).toHaveBeenCalledWith(data.workspaceId);

    // Branded HTML built from the recall body + gating flags, in the step's brand kit (ADR 0097).
    expect(mockBuildHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "<p>Hi #recall:name/fallback:there#</p>",
        survey: mockSurvey,
        response: mockResponse,
        attachResponseData: true,
        includeVariables: true,
        includeHiddenFields: true,
        emailStyle: runEmailStyle,
        locale: "en-US",
      })
    );
    expect(mockBuildHtml.mock.calls[0][0]).not.toHaveProperty("logoUrl");

    // HTML-only send (no `text`), resolved recipient, sanitized subject, stable Message-ID.
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const sendArgs = mockSendEmail.mock.calls[0][0];
    expect(sendArgs.emailType).toBe("workflow_email");
    expect(sendArgs).toMatchObject({
      to: "jane@example.com",
      replyTo: "support@example.com",
      subject: "Thanks for your response",
      html: "<html>branded</html>",
      auditContext: {
        trigger: "workflow",
        organizationId: "org1",
        surveyId: mockSurvey.id,
        responseId: mockResponse.id,
        workflowRunId: data.workflowRunId,
        workflowId: data.workflowId,
        configuredByUserId: "creator-1",
      },
    });
    // No `from` — the deployment MAIL_FROM default applies (Follow-Ups parity).
    expect(sendArgs.from).toBeUndefined();
    expect(sendArgs.text).toBeUndefined();
    expect(sendArgs.messageId).toMatch(/^<.+@example\.com>$/);

    // Claim-before-send: the step row is created `running` first, then updated to `succeeded` on the
    // same row (never a second create).
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ runId: baseRun.id, stepId: "send-email", status: "running" }),
      })
    );
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId_stepId: { runId: baseRun.id, stepId: "send-email" } },
        data: expect.objectContaining({
          status: "succeeded",
          output: {
            provider: "smtp",
            messageId: sendArgs.messageId,
            recipient: "jane@example.com",
            brandKit: runBrandKit,
          },
        }),
      })
    );

    const completion = lastRunWrite();
    expect(completion.data.status).toBe("completed");
    expect(completion.data.data?.steps[0]).toMatchObject({
      stepId: "send-email",
      stepType: "send_email",
      status: "succeeded",
      output: { provider: "smtp", messageId: sendArgs.messageId },
    });
  });

  test("resolves a literal-email `to` directly", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    // Rate-limited by the organization and the workflow's creator. The author chose the address, so
    // there is no per-recipient cap (ENG-3823).
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "teammate@example.com",
        rateLimit: { organizationId: "org1", actorUserId: "creator-1", externalRecipient: false },
      })
    );
  });

  test("does not send to a literal recipient outside the workspace allowlist (ENG-2029)", async () => {
    // A literal external recipient with no workspace access: the step fails and no email is sent,
    // even though the address resolves fine — the send-time backstop to the enable-time check.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("attacker@external-evil.example") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("attacker@external-evil.example") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  test("stops sending to a member whose team lost access to this workspace (ENG-2186)", async () => {
    // The workflow was enabled while the recipient still had access; the allowlist is workspace-
    // scoped, so once their team is unlinked from the workspace the live run must stop delivering
    // this workspace's response data to them — even though they are still in the organization.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["still-has-access@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("revoked-member@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("revoked-member@example.com") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockGetWorkspaceMemberEmails).toHaveBeenCalledWith(data.workspaceId);
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  test("matches a literal recipient against the allowlist case-insensitively (ENG-2029)", async () => {
    // The member allowlist is lowercased; a mixed-case literal `to` must still match and send.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("Teammate@Example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("Teammate@Example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "Teammate@Example.com" }));
  });

  test("fails closed for a literal recipient when the workspace resolves to nobody (ENG-2029)", async () => {
    // Empty allowlist → a literal recipient is rejected rather than sent unchecked.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, finalAttemptContext);

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          error: expect.stringContaining("cannot access this workspace"),
        }),
      })
    );
  });

  // A workflow created with an API key has no creator; its organization's owner is charged instead.
  test("charges the organization's owner for a workflow without a creator", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: null, definition: makeDefinition("contact") },
    });
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimit: expect.objectContaining({ actorUserId: "org-owner" }) })
    );
  });

  // With no organization there is no owner to fall back to and no organization to count against, so the
  // email reaches the limiter without one, which refuses it rather than skipping its caps.
  test("passes no organization and the creator unchanged when the workspace has no organization", async () => {
    mockGetOrganizationByWorkspaceId.mockResolvedValue(null);
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        rateLimit: { organizationId: undefined, actorUserId: "creator-1", externalRecipient: true },
      })
    );
  });

  test("still sends to a respondent-field recipient even when it is outside the member allowlist", async () => {
    // A field-resolved recipient is the respondent's own address, always allowed regardless of the
    // workspace allowlist — only literal addresses are gated.
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set());
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    // A respondent typed this address in, so it is also capped per recipient (ENG-3823).
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "jane@example.com",
        rateLimit: { organizationId: "org1", actorUserId: "creator-1", externalRecipient: true },
      })
    );
  });

  test("does not query the member allowlist when no step has a literal recipient", async () => {
    // The allowlist only gates literal addresses, so the common respondent-field run must not pay an
    // unbounded membership query on every completed response.
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockGetWorkspaceMemberEmails).not.toHaveBeenCalled();
    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "jane@example.com" }));
  });

  test("queries the member allowlist once when a step has a literal recipient", async () => {
    mockGetWorkspaceMemberEmails.mockResolvedValue(new Set(["teammate@example.com"]));
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("teammate@example.com") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("teammate@example.com") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockGetWorkspaceMemberEmails).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "teammate@example.com" }));
  });

  test("resolves a contact-info array `to` using index [2]", async () => {
    mockGetResponse.mockResolvedValue({
      ...mockResponse,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+1"] },
    });
    mockWorkflowRunFindFirst.mockResolvedValue({
      ...baseRun,
      workflowVersion: { definition: makeDefinition("contact") },
      workflow: { createdBy: "creator-1", definition: makeDefinition("contact") },
    });

    await processWorkflowRunJob(data, baseContext);

    expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "jane@example.com" }));
  });

  test("fails the step (no send) when the recipient cannot be resolved (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue({ ...mockResponse, data: { name: "Jane" } });

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockBuildHtml).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.data?.steps[0]).toMatchObject({ status: "failed" });
  });

  test("claims a WorkflowRunLog row per executed step (running → succeeded, no duplicate create)", async () => {
    await processWorkflowRunJob(data, baseContext);

    // Exactly one row claimed (create running) and one terminal update — never two creates for a step.
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          runId: baseRun.id,
          sequence: 1,
          stepId: "send-email",
          stepType: "send_email",
          status: "running",
        }),
      })
    );
    expect(mockWorkflowRunLogUpdate).toHaveBeenCalledTimes(1);
    expect(mockWorkflowRunLogUpdate.mock.calls[0][0].data.status).toBe("succeeded");
  });

  test("no-ops on a run that is already terminal (replay safe)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({ ...baseRun, status: "completed" });

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed" }),
      "Workflow run already terminal; skipping"
    );
  });

  test("drops the job when the run cannot be found for the workspace", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, baseContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockWorkflowRunUpdateMany).not.toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.any(Object),
      "Workflow run not found for workspace; dropping job"
    );
  });

  test("fails the run when the response is missing (final attempt → failed)", async () => {
    mockGetResponse.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/Response .* not found/);
  });

  test("fails the run when the survey is missing (final attempt → failed)", async () => {
    mockGetSurvey.mockResolvedValue(null);

    await expect(processWorkflowRunJob(data, finalAttemptContext)).resolves.toBeUndefined();

    expect(mockSendEmail).not.toHaveBeenCalled();
    const failure = lastRunWrite();
    expect(failure.data.status).toBe("failed");
    expect(failure.data.error).toMatch(/Survey .* not found/);
  });
});
