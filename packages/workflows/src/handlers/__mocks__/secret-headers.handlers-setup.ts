import { beforeEach, vi } from "vitest";
import type { WorkflowRowWithLastRun, WorkflowsLogger } from "../../services/ports";
import type { WorkflowsService } from "../../services/workflows.service";
import type { TWorkflowDefinition } from "../../types/document";
import type { AuthorizedWorkspace, WorkflowApiContext, WorkflowSecretStore } from "../context";
import { createWorkflowsHandlers } from "../workflows.handlers";

const surveyId = "cm9zr4q7i000108l84gozfggr";
export const workspaceId = "cm9zr4mps000008l8btfy1vtz";
export const workflowId = "cm9zr4t2b000208l8h2m1aq3c";
export const storedSecretId = "cm9zr4t2b000208l8secret01";
export const foreignSecretId = "cm9zr4t2b000208l8foreign1";
export const API_ORIGIN = "https://api.example.com";

type THeaderInput = Record<string, unknown>;

export const definitionWith = (headers: THeaderInput[], url = `${API_ORIGIN}/hook`): TWorkflowDefinition =>
  ({
    schemaVersion: 1,
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId, endingCardIds: [] },
    },
    nodes: [
      {
        id: "call",
        type: "action",
        actionType: "http_request",
        config: {
          method: "POST",
          url,
          queryParameters: [],
          headers,
          body: "{}",
          responseMode: "wait",
          continueOnError: false,
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger", target: "call" }],
    entryNodeId: "trigger",
  }) as unknown as TWorkflowDefinition;

export const makeRow = (overrides: Partial<WorkflowRowWithLastRun> = {}): WorkflowRowWithLastRun => ({
  id: workflowId,
  createdAt: new Date("2026-06-11T09:30:00.000Z"),
  updatedAt: new Date("2026-06-12T09:30:00.000Z"),
  name: "Call CRM",
  description: null,
  status: "draft",
  workspaceId,
  createdBy: null,
  creator: null,
  definition: definitionWith([{ name: "Authorization", secret: true, secretId: storedSecretId }]),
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

export const store = {
  create: vi.fn<WorkflowSecretStore["create"]>(),
  replace: vi.fn<WorkflowSecretStore["replace"]>(),
  deleteUnreferenced: vi.fn<WorkflowSecretStore["deleteUnreferenced"]>(),
  readBoundOrigins: vi.fn<WorkflowSecretStore["readBoundOrigins"]>(),
};
export const recordAudit = vi.fn<NonNullable<WorkflowApiContext["recordAudit"]>>();
export const recordSecretHeaderChanges =
  vi.fn<NonNullable<WorkflowApiContext["recordSecretHeaderChanges"]>>();
const logger: WorkflowsLogger = { warn: vi.fn(), error: vi.fn() };
const authorized: AuthorizedWorkspace = { workspaceId, organizationId: "cm9zr5org00000000000000000" };

export const makeCtx = (overrides: Partial<WorkflowApiContext> = {}): WorkflowApiContext => ({
  userId: "cm9zr52kh000508l8e3q7bw9j",
  requestId: "req_1",
  logger,
  authorize: vi.fn().mockResolvedValue(authorized),
  verifyTriggerSurvey: vi.fn().mockResolvedValue({ surveyExists: true, missingEndingCardIds: [] }),
  verifyRecipientsAllowed: vi.fn().mockResolvedValue({ disallowedEmails: [] }),
  listUnreadableSurveyIds: vi.fn().mockResolvedValue([]),
  loadCreateInviteChecks: vi.fn().mockResolvedValue({ surveys: [], isContactsEnabled: true }),
  secrets: store,
  recordAudit,
  recordSecretHeaderChanges,
  ...overrides,
});

export const jsonRequest = (method: string, body: unknown): Request =>
  new Request("http://localhost/api/v3/workflows", {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });

/** The definition the handler handed to the service, i.e. what would be persisted. */
export const persistedDefinition = (
  call: { definition?: TWorkflowDefinition } | undefined
): TWorkflowDefinition => {
  if (!call?.definition) throw new Error("expected a persisted definition");
  return call.definition;
};

export const headersOf = (definition: TWorkflowDefinition): THeaderInput[] => {
  const node = definition.nodes[0];
  if (node.type !== "action" || node.actionType !== "http_request") throw new Error("expected http_request");
  return node.config.headers;
};

/** Echo the definition the service was asked to save back as the stored row. */
export const echoUpdate = () =>
  service.updateWorkflow.mockImplementation((_scope, data) =>
    // A write without a definition (the guarded write under a precondition) leaves it as stored.
    Promise.resolve(data.definition ? makeRow({ definition: persistedDefinition(data) }) : makeRow())
  );

beforeEach(() => {
  vi.clearAllMocks();
  store.create.mockResolvedValue({ id: storedSecretId });
  store.replace.mockImplementation(({ secretId }) => Promise.resolve({ id: secretId }));
  store.deleteUnreferenced.mockResolvedValue(undefined);
  store.readBoundOrigins.mockImplementation(({ secretIds }) =>
    Promise.resolve(new Map(secretIds.map((id) => [id, API_ORIGIN])))
  );
});
