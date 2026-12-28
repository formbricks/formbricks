import type { TWorkflowDefinition, TWorkflowRunResource, TWorkflowRunStep } from "@formbricks/workflows";

// A Webhook workflow: If/else "Enterprise customer?" → Then: Send email, Else: HTTP request.
export const definition = {
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    {
      id: "branch",
      type: "if_else",
      label: "Enterprise customer?",
      config: {
        condition: {
          id: "group",
          connector: "and",
          conditions: [
            { id: "c1", left: { path: "payload.channel" }, operator: "equals", right: "call" },
            {
              id: "nested",
              connector: "or",
              conditions: [
                { id: "c2", left: { path: "payload.resolved" }, operator: "equals", right: false },
              ],
            },
          ],
        },
      },
    },
    { id: "email", type: "action", actionType: "send_email", config: {} },
    { id: "http", type: "action", actionType: "http_request", label: "Data layer", config: {} },
    { id: "after-http", type: "action", actionType: "send_email", config: {} },
  ],
  edges: [
    { id: "e0", source: "trigger", target: "branch" },
    { id: "e1", source: "branch", sourceHandle: "then", target: "email" },
    { id: "e2", source: "branch", sourceHandle: "else", target: "http" },
    { id: "e3", source: "http", target: "after-http" },
  ],
} as unknown as TWorkflowDefinition;

export const step = (
  overrides: Partial<TWorkflowRunStep> & Pick<TWorkflowRunStep, "stepId">
): TWorkflowRunStep => ({
  stepType: "send_email",
  status: "succeeded",
  error: null,
  startedAt: null,
  finishedAt: null,
  outcomeUnknown: false,
  detail: null,
  ...overrides,
});

export const buildRun = (overrides: Partial<TWorkflowRunResource> = {}): TWorkflowRunResource =>
  ({
    id: "run_1",
    isDryRun: false,
    triggerType: "webhook",
    triggerPayload: {
      type: "webhook",
      workspaceId: "ws",
      payload: { channel: "call" },
      triggeredAt: "2026-11-12T09:31:12.000Z",
    },
    steps: [],
    ...overrides,
  }) as TWorkflowRunResource;
