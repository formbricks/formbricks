import { type TWorkflowDefinition, type TWorkflowResource } from "@formbricks/workflows";

export const definition = {
  schemaVersion: 1,
  entryNodeId: "trigger-1",
  trigger: { id: "trigger-1", type: "trigger" },
  nodes: [],
  edges: [],
} as unknown as TWorkflowDefinition;

export const workflow = {
  id: "wf1",
  name: "Hello",
  description: "Desc",
  status: "draft",
  definition,
} as unknown as TWorkflowResource;

export const graphDefinition = () =>
  ({
    schemaVersion: 1,
    entryNodeId: "trigger-1",
    trigger: { id: "trigger-1", type: "trigger", ui: { position: { x: 0, y: 0 } } },
    nodes: [
      { id: "n1", type: "action", ui: { position: { x: 100, y: 100 } } },
      { id: "n2", type: "action", ui: { position: { x: 200, y: 300 } } },
    ],
    edges: [
      { id: "e1", source: "trigger-1", target: "n1", sourceHandle: "true" },
      { id: "e2", source: "n1", target: "n2" },
    ],
  }) as unknown as TWorkflowDefinition;
