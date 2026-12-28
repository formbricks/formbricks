import type { TFunction } from "i18next";
import type { TWorkflowDefinition } from "@formbricks/workflows";

export const t = ((key: string) => key) as unknown as TFunction;

export const buildDefinition = (overrides?: Partial<TWorkflowDefinition>): TWorkflowDefinition => ({
  schemaVersion: 1,
  entryNodeId: "trigger-1",
  trigger: {
    id: "trigger-1",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId: "u9aohwvk1n3e0gms8p2q6lwt", endingCardIds: [] },
    ui: { position: { x: 0, y: 0 } },
  },
  nodes: [
    {
      id: "action-1",
      type: "action",
      actionType: "send_email",
      label: "Send email",
      config: {
        to: "respondent@example.com",
        from: "team@example.com",
        replyTo: [],
        subject: "Thanks",
        body: "Body",
        attachResponseData: false,
      },
      ui: { position: { x: 0, y: 0 } },
    },
  ],
  edges: [{ id: "edge-1", source: "trigger-1", target: "action-1" }],
  ...overrides,
});

export const emailNode = (id: string) =>
  ({
    id,
    type: "action",
    actionType: "send_email",
    config: {
      to: "respondent@example.com",
      from: "team@example.com",
      replyTo: [],
      subject: "Thanks",
      body: "Body",
      attachResponseData: false,
    },
    ui: { position: { x: 0, y: 0 } },
  }) as TWorkflowDefinition["nodes"][number];

export const ifElseNode = (id: string) =>
  ({
    id,
    type: "if_else",
    config: {
      condition: {
        id: `${id}-group`,
        connector: "and",
        conditions: [
          { id: `${id}-c1`, left: { path: "payload.channel" }, operator: "equals", right: "call" },
        ],
      },
    },
    ui: { position: { x: 0, y: 0 } },
  }) as TWorkflowDefinition["nodes"][number];

// trigger → if-1; Then → email-a; Else is empty.
export const branchDefinition = () =>
  buildDefinition({
    nodes: [ifElseNode("if-1"), emailNode("email-a")],
    edges: [
      { id: "e-trigger", source: "trigger-1", target: "if-1" },
      { id: "e-then", source: "if-1", target: "email-a", sourceHandle: "then" },
    ],
  });
