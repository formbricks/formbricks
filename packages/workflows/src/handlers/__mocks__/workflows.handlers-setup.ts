import { beforeEach, vi } from "vitest";
import type { WorkflowRowWithLastRun, WorkflowsLogger } from "../../services/ports";
import type { WorkflowsService } from "../../services/workflows.service";
import type { AuthorizedWorkspace, WorkflowApiContext } from "../context";
import { createWorkflowsHandlers } from "../workflows.handlers";

export const surveyId = "cm9zr4q7i000108l84gozfggr";
export const workspaceId = "cm9zr4mps000008l8btfy1vtz";
export const workflowId = "cm9zr4t2b000208l8h2m1aq3c";
export const responseId = "cm9zr4rsp000708l8bqccpfrx";

export const definition = {
  schemaVersion: 1 as const,
  trigger: {
    id: "trigger",
    type: "trigger" as const,
    triggerType: "response.completed" as const,
    config: { surveyId, endingCardIds: [] },
  },
  nodes: [
    {
      id: "send-email",
      type: "action" as const,
      actionType: "send_email" as const,
      config: {
        from: "noreply@example.com",
        to: "support@example.com",
        replyTo: ["support@example.com"],
        subject: "Thanks",
        body: "Thanks for your response.",
        attachResponseData: true,
      },
    },
  ],
  edges: [{ id: "e1", source: "trigger", target: "send-email" }],
  entryNodeId: "trigger",
};

export const makeRow = (overrides: Partial<WorkflowRowWithLastRun> = {}): WorkflowRowWithLastRun => ({
  id: workflowId,
  createdAt: new Date("2026-06-11T09:30:00.000Z"),
  updatedAt: new Date("2026-06-12T09:30:00.000Z"),
  name: "Notify team",
  description: null,
  status: "draft",
  workspaceId,
  createdBy: null,
  creator: null,
  definition,
  runs: [],
  _count: { runs: 0 },
  ...overrides,
});

export const service = {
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
export const handlers = createWorkflowsHandlers(service);

export const readJson = async <T>(res: Response): Promise<T> => (await res.json()) as T;

export const authorizeAllow = vi.fn<WorkflowApiContext["authorize"]>();
export const verifyTriggerSurvey = vi.fn<WorkflowApiContext["verifyTriggerSurvey"]>();
export const verifyRecipientsAllowed = vi.fn<WorkflowApiContext["verifyRecipientsAllowed"]>();
export const listUnreadableSurveyIds = vi.fn<WorkflowApiContext["listUnreadableSurveyIds"]>();
export const loadCreateInviteChecks = vi.fn<WorkflowApiContext["loadCreateInviteChecks"]>();
export const logger: WorkflowsLogger = { warn: vi.fn(), error: vi.fn() };

export const authorized: AuthorizedWorkspace = { workspaceId, organizationId: "cm9zr5org00000000000000000" };

export const makeCtx = (overrides: Partial<WorkflowApiContext> = {}): WorkflowApiContext => ({
  userId: "cm9zr52kh000508l8e3q7bw9j",
  requestId: "req_1",
  instance: "https://app.formbricks.com",
  logger,
  authorize: authorizeAllow,
  verifyTriggerSurvey,
  verifyRecipientsAllowed,
  listUnreadableSurveyIds,
  loadCreateInviteChecks,
  ...overrides,
});

export const deniedResponse = (): Response =>
  Response.json(
    { title: "Forbidden", status: 403, detail: "denied", requestId: "req_1", code: "forbidden" },
    { status: 403, headers: { "Content-Type": "application/problem+json" } }
  );

beforeEach(() => {
  vi.clearAllMocks();
  authorizeAllow.mockResolvedValue(authorized);
  verifyTriggerSurvey.mockResolvedValue({ surveyExists: true, missingEndingCardIds: [] });
  verifyRecipientsAllowed.mockResolvedValue({ disallowedEmails: [] });
  listUnreadableSurveyIds.mockResolvedValue([]);
  loadCreateInviteChecks.mockResolvedValue({ surveys: [], isContactsEnabled: true });
});
