import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  WorkflowRowWithLastRun,
  WorkflowRunWithLogsRow,
  WorkflowSampleRow,
  WorkflowsLogger,
} from "../services/ports";
import type { WorkflowsService } from "../services/workflows.service";
import type { AuthorizedWorkspace, WorkflowApiContext } from "./context";
import { createWorkflowsHandlers } from "./workflows.handlers";

const workspaceId = "cm9zr4mps000008l8btfy1vtz";
const workflowId = "cm9zr4t2b000208l8h2m1aq3c";
const runId = "cm9zr5run000000000000000a";
const surveyId = "cm9zr4q7i000108l84gozfggr";

const webhookDefinition = {
  schemaVersion: 1 as const,
  trigger: { id: "trigger", type: "trigger" as const, triggerType: "webhook" as const, config: {} },
  nodes: [
    {
      id: "send-email",
      type: "action" as const,
      actionType: "send_email" as const,
      config: {
        from: "noreply@example.com",
        to: "support@example.com",
        replyTo: [],
        subject: "New order",
        body: "An order came in.",
        attachResponseData: false,
      },
    },
  ],
  edges: [{ id: "e1", source: "trigger", target: "send-email" }],
  entryNodeId: "trigger",
};

const responseId = "cm9zr5res000000000000000a";
const endingId = "cm9zr4end000008l8btfy1vtz";

const responseDefinition = {
  ...webhookDefinition,
  trigger: {
    id: "trigger",
    type: "trigger" as const,
    triggerType: "response.completed" as const,
    config: { surveyId, endingCardIds: [] },
  },
};

const makeRow = (overrides: Partial<WorkflowRowWithLastRun> = {}): WorkflowRowWithLastRun => ({
  id: workflowId,
  createdAt: new Date("2026-11-01T09:30:00.000Z"),
  updatedAt: new Date("2026-11-02T09:30:00.000Z"),
  name: "Orders",
  description: null,
  status: "draft",
  workspaceId,
  createdBy: null,
  creator: null,
  definition: webhookDefinition,
  runs: [],
  _count: { runs: 0 },
  ...overrides,
});

const makeSample = (sample: Record<string, unknown>): WorkflowSampleRow => ({
  workflowId,
  workspaceId,
  source: "trigger",
  sample,
  lastCalledAt: null,
  lastCallerIp: null,
  updatedAt: new Date("2026-11-03T10:00:00.000Z"),
});

const makeRunDetail = (payload: Record<string, unknown>): WorkflowRunWithLogsRow => ({
  id: runId,
  createdAt: new Date("2026-11-13T10:00:00.000Z"),
  updatedAt: new Date("2026-11-13T10:00:01.000Z"),
  workflowId,
  workspaceId,
  workflowVersionId: null,
  responseId: null,
  status: "completed",
  triggerType: "webhook",
  surveyId: null,
  isDryRun: true,
  attempt: 1,
  error: null,
  startedAt: new Date("2026-11-13T10:00:00.000Z"),
  finishedAt: new Date("2026-11-13T10:00:01.000Z"),
  triggerPayload: { type: "webhook", workspaceId, payload, triggeredAt: "2026-11-13T10:00:00.000Z" },
  data: { steps: [] },
  idempotencyKey: null,
  nextAttemptAt: null,
  lastErrorAt: null,
  callerIp: null,
  contentDeletedAt: null,
  contentRetentionDays: null,
  workflowVersion: null,
  logs: [
    {
      id: "cm9zr5log0000000000000000a",
      runId,
      sequence: 1,
      stepId: "send-email",
      stepType: "send_email",
      status: "succeeded",
      input: { to: "support@example.com", subject: "New order" },
      output: { recipient: "support@example.com" },
      error: null,
      startedAt: new Date("2026-11-13T10:00:00.000Z"),
      finishedAt: new Date("2026-11-13T10:00:01.000Z"),
    },
  ],
});

const service = {
  listWorkflows: vi.fn<WorkflowsService["listWorkflows"]>(),
  createWorkflow: vi.fn<WorkflowsService["createWorkflow"]>(),
  getWorkflowById: vi.fn<WorkflowsService["getWorkflowById"]>(),
  updateWorkflow: vi.fn<WorkflowsService["updateWorkflow"]>(),
  duplicateWorkflow: vi.fn<WorkflowsService["duplicateWorkflow"]>(),
  deleteWorkflow: vi.fn<WorkflowsService["deleteWorkflow"]>(),
  setStatus: vi.fn<WorkflowsService["setStatus"]>(),
  enableWorkflow: vi.fn<WorkflowsService["enableWorkflow"]>(),
  disableWorkflow: vi.fn<WorkflowsService["disableWorkflow"]>(),
  listWorkflowRuns: vi.fn<WorkflowsService["listWorkflowRuns"]>(),
  getWorkflowRun: vi.fn<WorkflowsService["getWorkflowRun"]>(),
  regenerateWebhookToken: vi.fn<WorkflowsService["regenerateWebhookToken"]>(),
  revealWebhookToken: vi.fn<WorkflowsService["revealWebhookToken"]>(),
  getTriggerSample: vi.fn<WorkflowsService["getTriggerSample"]>(),
  getLastCall: vi.fn<WorkflowsService["getLastCall"]>(),
  setTriggerSample: vi.fn<WorkflowsService["setTriggerSample"]>(),
  createTestRun: vi.fn<WorkflowsService["createTestRun"]>(),
};
const handlers = createWorkflowsHandlers(service);

const authorize = vi.fn<WorkflowApiContext["authorize"]>();
const recordAudit = vi.fn<NonNullable<WorkflowApiContext["recordAudit"]>>();
const runTest = vi.fn<NonNullable<WorkflowApiContext["runTest"]>>();
const loadTestRunResponse = vi.fn<NonNullable<WorkflowApiContext["loadTestRunResponse"]>>();
const logger: WorkflowsLogger = { warn: vi.fn(), error: vi.fn() };
const authorized: AuthorizedWorkspace = { workspaceId, organizationId: "cm9zr5org00000000000000000" };

const makeCtx = (overrides: Partial<WorkflowApiContext> = {}): WorkflowApiContext => ({
  userId: "cm9zr52kh000508l8e3q7bw9j",
  requestId: "req_1",
  logger,
  authorize,
  verifyTriggerSurvey: vi.fn(),
  verifyRecipientsAllowed: vi.fn().mockResolvedValue({ disallowedEmails: [] }),
  listUnreadableSurveyIds: vi.fn().mockResolvedValue([]),
  loadCreateInviteChecks: vi.fn().mockResolvedValue({ surveys: [], isContactsEnabled: true }),
  recordAudit,
  runTest,
  loadTestRunResponse,
  ...overrides,
});

const request = (body?: unknown): Request =>
  new Request(`http://localhost/api/v3/workflows/${workflowId}/test-runs`, {
    method: "POST",
    body: body === undefined ? "" : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });

const startTestRun = (body?: unknown, ctx = makeCtx()) =>
  handlers.createTestRun({ req: request(body), ctx, params: { workflowId } });

beforeEach(() => {
  vi.clearAllMocks();
  authorize.mockResolvedValue(authorized);
  service.getWorkflowById.mockResolvedValue(makeRow());
  service.getTriggerSample.mockResolvedValue(makeSample({ order: { id: 7 } }));
  service.createTestRun.mockResolvedValue({ id: runId });
  service.getWorkflowRun.mockImplementation(() => {
    const calls = service.createTestRun.mock.calls;
    const trigger = calls.length > 0 ? calls[0][1].triggerPayload : null;
    return Promise.resolve(makeRunDetail(trigger?.type === "webhook" ? trigger.payload : {}));
  });
  runTest.mockResolvedValue(undefined);
});

describe("createTestRun", () => {
  test("runs the draft with the payload from the body and answers 201 with the run", async () => {
    const res = await startTestRun({ payload: { order: { id: 42 } } });

    expect(res.status).toBe(201);
    expect(res.headers.get("Location")).toBe(`/api/v3/workflows/runs/${runId}`);
    const [scope, created] = service.createTestRun.mock.calls[0];
    expect(scope).toEqual({ workflowId, workspaceId });
    expect(created.triggerPayload).toMatchObject({
      type: "webhook",
      workspaceId,
      payload: { order: { id: 42 } },
    });
    // The draft it runs is saved with the run, so its graph can be drawn after the draft changes.
    expect(created.definition).toMatchObject({
      trigger: { triggerType: "webhook" },
      nodes: [{ id: "send-email" }],
      entryNodeId: "trigger",
    });
    expect(runTest).toHaveBeenCalledWith({ runId, workflowId, workspaceId });
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      id: runId,
      isDryRun: true,
      workflowVersionId: null,
      steps: [{ stepId: "send-email", detail: { kind: "send_email", recipient: "support@example.com" } }],
    });
  });

  test("uses the stored Sample payload when the body has none", async () => {
    await startTestRun({});
    await startTestRun();

    expect(service.createTestRun).toHaveBeenCalledTimes(2);
    for (const call of service.createTestRun.mock.calls) {
      expect(call[1].triggerPayload).toMatchObject({ payload: { order: { id: 7 } } });
    }
  });

  test("refuses a run with no payload and no Sample payload, creating nothing", async () => {
    service.getTriggerSample.mockResolvedValue(null);

    const res = await startTestRun({});

    expect(res.status).toBe(422);
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("needs write access", async () => {
    authorize.mockResolvedValue(Response.json({ code: "forbidden" }, { status: 403 }));

    const res = await startTestRun({ payload: {} });

    expect(res.status).toBe(403);
    expect(authorize).toHaveBeenCalledWith(workspaceId, "readWrite");
    expect(service.createTestRun).not.toHaveBeenCalled();
    expect(runTest).not.toHaveBeenCalled();
  });

  test("answers an unknown workflow like a forbidden one", async () => {
    service.getWorkflowById.mockResolvedValue(null);

    expect((await startTestRun({ payload: {} })).status).toBe(403);
  });

  test("refuses an archived workflow", async () => {
    service.getWorkflowById.mockResolvedValueOnce(makeRow({ status: "archived" }));
    expect((await startTestRun({ payload: {} })).status).toBe(422);
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("refuses a workflow with no trigger yet", async () => {
    service.getWorkflowById.mockResolvedValueOnce(
      makeRow({ definition: { ...webhookDefinition, trigger: null } })
    );
    expect((await startTestRun({})).status).toBe(422);
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("a Webhook workflow refuses a responseId", async () => {
    const res = await startTestRun({ responseId });

    expect(res.status).toBe(400);
    expect(loadTestRunResponse).not.toHaveBeenCalled();
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("refuses a draft that cannot run, naming what to fix", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: { ...webhookDefinition, edges: [] } }));

    const res = await startTestRun({ payload: {} });

    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe("workflow_not_executable");
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("refuses a payload that is not a JSON object within the limits, and unknown body keys", async () => {
    expect((await startTestRun({ payload: [1, 2] })).status).toBe(400);
    expect((await startTestRun({ payload: { a: "x".repeat(101 * 1024) } })).status).toBe(413);
    expect((await startTestRun({ payload: {}, sample: true })).status).toBe(400);
    expect(service.createTestRun).not.toHaveBeenCalled();
  });

  test("is audited with the run id only, never the payload", async () => {
    await startTestRun({ payload: { email: "ana@example.com" } });

    expect(recordAudit).toHaveBeenCalledWith({
      targetId: workflowId,
      workspaceId,
      newObject: { runId, status: "completed" },
    });
  });
});

describe("createTestRun for a Schedule workflow", () => {
  const scheduleDefinition = {
    ...webhookDefinition,
    trigger: {
      id: "trigger",
      type: "trigger" as const,
      triggerType: "schedule" as const,
      config: {
        timeZone: "Europe/Berlin",
        schedule: { type: "days_of_week" as const, days: ["mon" as const], time: "08:00" },
      },
    },
  };

  beforeEach(() => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: scheduleDefinition }));
    vi.useFakeTimers({ toFake: ["Date"] });
    // Saturday 5 December 2026: the next Monday 08:00 in Berlin is 7 December, 07:00 UTC.
    vi.setSystemTime(new Date("2026-12-05T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("uses the next time the draft's schedule would fire, with nothing to send", async () => {
    const res = await startTestRun();

    expect(res.status).toBe(201);
    expect(service.createTestRun.mock.calls[0][1].triggerPayload).toMatchObject({
      type: "schedule",
      workspaceId,
      scheduledAt: "2026-12-07T08:00:00+01:00",
      date: "2026-12-07",
      timeZone: "Europe/Berlin",
    });
  });

  test("takes another scheduled time from the caller, read in the trigger's time zone", async () => {
    await startTestRun({ scheduledAt: "2026-12-24T23:30:00Z" });

    expect(service.createTestRun.mock.calls[0][1].triggerPayload).toMatchObject({
      scheduledAt: "2026-12-25T00:30:00+01:00",
      date: "2026-12-25",
    });
  });

  test("refuses a payload or a responseId", async () => {
    expect((await startTestRun({ payload: { a: 1 } })).status).toBe(400);
    expect((await startTestRun({ responseId })).status).toBe(400);
    expect(service.createTestRun).not.toHaveBeenCalled();
  });
});

describe("createTestRun for a Response completed workflow", () => {
  beforeEach(() => {
    service.getWorkflowById.mockResolvedValue(makeRow({ definition: responseDefinition }));
    loadTestRunResponse.mockResolvedValue({
      id: responseId,
      surveyId,
      endingId,
      data: { nps: 9 },
    });
  });

  test("runs against the picked response, looked up within the trigger's survey and workspace", async () => {
    const res = await startTestRun({ responseId });

    expect(res.status).toBe(201);
    expect(loadTestRunResponse).toHaveBeenCalledWith({ workspaceId, surveyId, responseId });
    const [scope, created] = service.createTestRun.mock.calls[0];
    expect(scope).toEqual({ workflowId, workspaceId });
    expect(created.triggerPayload).toMatchObject({
      type: "response.completed",
      workspaceId,
      surveyId,
      responseId,
      endingCardId: endingId,
      data: { nps: 9 },
    });
    expect(runTest).toHaveBeenCalledWith({ runId, workflowId, workspaceId });
  });

  test("leaves the ending out for a response that reached none", async () => {
    loadTestRunResponse.mockResolvedValue({ id: responseId, surveyId, endingId: null, data: {} });

    await startTestRun({ responseId });

    expect(service.createTestRun.mock.calls[0][1].triggerPayload).not.toHaveProperty("endingCardId");
  });

  test("refuses a response outside the trigger's survey or workspace like an unknown id, running nothing", async () => {
    loadTestRunResponse.mockResolvedValue(null);

    const res = await startTestRun({ responseId });

    expect(res.status).toBe(403);
    expect(service.createTestRun).not.toHaveBeenCalled();
    expect(runTest).not.toHaveBeenCalled();
  });

  test("needs a responseId and refuses a payload", async () => {
    expect((await startTestRun({})).status).toBe(400);
    expect((await startTestRun({ payload: { nps: 9 } })).status).toBe(400);
    expect((await startTestRun({ responseId: "not-a-cuid" })).status).toBe(400);
    expect(loadTestRunResponse).not.toHaveBeenCalled();
    expect(service.createTestRun).not.toHaveBeenCalled();
  });
});
