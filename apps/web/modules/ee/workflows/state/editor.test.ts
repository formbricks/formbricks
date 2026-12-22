import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import {
  type TWorkflowDefinition,
  type TWorkflowResource,
  getTriggerEndingCardIds,
} from "@formbricks/workflows";
import { WORKFLOW_CANVAS_NODE_SPACING } from "@/modules/ee/workflows/lib/canvas-geometry";
import {
  addWorkflowTriggerAtom,
  appendSendEmailAfterNodeAtom,
  appendWorkflowStepAfterNodeAtom,
  canAddWorkflowStepAtom,
  canEditWorkflowDefinitionAtom,
  canMutateCanvasAtom,
  cancelWorkflowStepCutAtom,
  clearWorkflowNodeFieldFocusAtom,
  closeWorkflowNodeConfigModalAtom,
  copyWorkflowStepAtom,
  countStepsOnBranches,
  cutWorkflowStepAtom,
  cutWorkflowStepIdsAtom,
  deleteWorkflowNodeAtom,
  deriveTriggerEndingProblems,
  deriveWorkflowValidation,
  hasBoundTriggerSurveyAtom,
  hasWorkflowSaveFailedAtom,
  hydrateWorkflowEditorAtom,
  insertWorkflowStepOnEdgeAtom,
  isCanvasLockedAtom,
  isWorkflowDirtyAtom,
  isWorkflowInspectorCollapsedAtom,
  isWorkflowNodeConfigModalOpenAtom,
  isWorkflowSavingAtom,
  isWorkflowSnapToCanvasEnabledAtom,
  isWorkflowTransitioningAtom,
  markWorkflowDraftSavedAtom,
  openWorkflowNodeConfigModalAtom,
  pasteWorkflowStepsAtom,
  requestWorkflowNodeFieldFocusAtom,
  selectedWorkflowNodeIdAtom,
  setSelectedWorkflowNodeIdAtom,
  setWorkflowAtom,
  setWorkflowDefinitionAtom,
  setWorkflowDescriptionAtom,
  setWorkflowNameAtom,
  setWorkflowSaveErrorAtom,
  setWorkflowSavingAtom,
  setWorkflowSnapToCanvasEnabledAtom,
  setWorkflowTransitioningAtom,
  toggleWorkflowInspectorAtom,
  workflowAtom,
  workflowDefinitionAtom,
  workflowDescriptionAtom,
  workflowDraftInvalidAtom,
  workflowDraftSignatureAtom,
  workflowEditorAtom,
  workflowFlowNodesAtom,
  workflowLastSavedAtAtom,
  workflowNameAtom,
  workflowNodeFieldFocusRequestAtom,
  workflowSaveErrorAtom,
  workflowStepClipboardAtom,
  workflowValidationProblemsAtom,
  workflowValidityAtom,
} from "./editor";

const definition = {
  schemaVersion: 1,
  entryNodeId: "trigger-1",
  trigger: { id: "trigger-1", type: "trigger" },
  nodes: [],
  edges: [],
} as unknown as TWorkflowDefinition;

const workflow = {
  id: "wf1",
  name: "Hello",
  description: "Desc",
  status: "draft",
  definition,
} as unknown as TWorkflowResource;

describe("hydrateWorkflowEditorAtom", () => {
  test("seeds name, description, definition, selection from the workflow", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });

    expect(store.get(workflowAtom)).toBe(workflow);
    expect(store.get(workflowNameAtom)).toBe("Hello");
    expect(store.get(workflowDescriptionAtom)).toBe("Desc");
    expect(store.get(workflowDefinitionAtom)).toBe(definition);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("trigger-1");
  });

  test("description falls back to empty string when null", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: { ...workflow, description: null },
      flowNodes: [],
      isReadOnly: false,
    });

    expect(store.get(workflowDescriptionAtom)).toBe("");
  });
});

describe("simple setters", () => {
  test("name / description / saving / transitioning / snap update their slice", () => {
    const store = createStore();
    store.set(setWorkflowNameAtom, "n");
    store.set(setWorkflowDescriptionAtom, "d");
    store.set(setWorkflowSavingAtom, true);
    store.set(setWorkflowTransitioningAtom, true);
    store.set(setWorkflowSnapToCanvasEnabledAtom, false);
    store.set(setSelectedWorkflowNodeIdAtom, "node-x");

    expect(store.get(workflowNameAtom)).toBe("n");
    expect(store.get(workflowDescriptionAtom)).toBe("d");
    expect(store.get(isWorkflowSavingAtom)).toBe(true);
    expect(store.get(isWorkflowTransitioningAtom)).toBe(true);
    expect(store.get(isWorkflowSnapToCanvasEnabledAtom)).toBe(false);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("node-x");
  });
});

describe("definition + flow node updaters accept value or callback", () => {
  test("setWorkflowDefinitionAtom resolves SetStateAction", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, definition);
    expect(store.get(workflowDefinitionAtom)).toBe(definition);

    store.set(setWorkflowDefinitionAtom, (current) => ({ ...current!, entryNodeId: "z" }));
    expect(store.get(workflowDefinitionAtom)?.entryNodeId).toBe("z");
  });

  test("workflowFlowNodesAtom resolves SetStateAction", () => {
    const store = createStore();
    store.set(workflowFlowNodesAtom, [{ id: "n1" } as never]);
    expect(store.get(workflowFlowNodesAtom)).toHaveLength(1);

    store.set(workflowFlowNodesAtom, (current) => [...current, { id: "n2" } as never]);
    expect(store.get(workflowFlowNodesAtom).map((n) => n.id)).toEqual(["n1", "n2"]);
  });

  test("flow nodes stay mutable after immer-produced writes (ReactFlow mutates measured dimensions)", () => {
    // Regression: flowNodes used to live inside the immer-produced editor state, so immer's
    // auto-freeze made ReactFlow's applyNodeChanges throw "Cannot assign to read only property
    // 'width'" as soon as it measured a node.
    const store = createStore();
    const node = { id: "n1", measured: { width: 100, height: 40 } };
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [node as never], isReadOnly: false });
    store.set(setWorkflowNameAtom, "renamed");

    const [storedNode] = store.get(workflowFlowNodesAtom);
    expect(Object.isFrozen(storedNode)).toBe(false);
    expect(() => {
      (storedNode as unknown as { measured: { width: number } }).measured.width = 120;
    }).not.toThrow();
    expect(node.measured.width).toBe(120);
  });
});

describe("inspector + node-config modal", () => {
  test("toggle flips the collapsed flag", () => {
    const store = createStore();
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(false);
    store.set(toggleWorkflowInspectorAtom);
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(true);

    store.set(toggleWorkflowInspectorAtom);
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(false);
  });

  test("open sets the selected node + flag, close just lowers the flag", () => {
    const store = createStore();
    store.set(openWorkflowNodeConfigModalAtom, "node-1");
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("node-1");

    store.set(closeWorkflowNodeConfigModalAtom);
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(false);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("node-1");
  });
});

describe("setWorkflowAtom", () => {
  test("replaces the workflow snapshot without overwriting in-flight edits", () => {
    const store = createStore();
    store.set(setWorkflowNameAtom, "draft name");
    store.set(setWorkflowAtom, workflow);

    expect(store.get(workflowAtom)).toBe(workflow);
    expect(store.get(workflowNameAtom)).toBe("draft name");
  });
});

const workflowWithStatus = (status: string) => ({ ...workflow, status }) as unknown as TWorkflowResource;

describe("canEditWorkflowDefinitionAtom", () => {
  test.each([
    ["draft", true],
    ["disabled", true],
    ["enabled", false],
    ["archived", false],
  ])("status %s -> %s", (status, expected) => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: workflowWithStatus(status),
      flowNodes: [],
      isReadOnly: false,
    });
    expect(store.get(canEditWorkflowDefinitionAtom)).toBe(expected);
  });

  test("is false when there is no workflow", () => {
    const store = createStore();
    expect(store.get(canEditWorkflowDefinitionAtom)).toBe(false);
  });

  test("is false for a read-only member even on an editable status", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: workflowWithStatus("draft"),
      flowNodes: [],
      isReadOnly: true,
    });
    expect(store.get(canEditWorkflowDefinitionAtom)).toBe(false);
  });
});

describe("canMutateCanvasAtom", () => {
  test("requires an editable status AND an unlocked canvas", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: workflowWithStatus("draft"),
      flowNodes: [],
      isReadOnly: false,
    });

    // Canvas starts in pointer mode (unlocked), so a draft is mutable right away.
    expect(store.get(isCanvasLockedAtom)).toBe(false);
    expect(store.get(canMutateCanvasAtom)).toBe(true);

    // Switching to pan mode blocks mutations even on an editable status.
    store.set(isCanvasLockedAtom, true);
    expect(store.get(canMutateCanvasAtom)).toBe(false);
    store.set(isCanvasLockedAtom, false);
    expect(store.get(canMutateCanvasAtom)).toBe(true);

    // Editable status removed -> blocked again even while unlocked.
    store.set(hydrateWorkflowEditorAtom, {
      workflow: workflowWithStatus("enabled"),
      flowNodes: [],
      isReadOnly: false,
    });
    store.set(isCanvasLockedAtom, false);
    expect(store.get(canMutateCanvasAtom)).toBe(false);
  });

  test("is false for a read-only member on an editable, unlocked canvas", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: workflowWithStatus("draft"),
      flowNodes: [],
      isReadOnly: true,
    });
    expect(store.get(isCanvasLockedAtom)).toBe(false);
    expect(store.get(canMutateCanvasAtom)).toBe(false);
  });
});

describe("openWorkflowNodeConfigModalAtom", () => {
  test("expands a collapsed inspector when a node is opened", () => {
    const store = createStore();
    store.set(toggleWorkflowInspectorAtom); // collapse
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(true);

    store.set(openWorkflowNodeConfigModalAtom, "node-9");
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(false);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("node-9");
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
  });

  test("drops a field focus request a form never consumed", () => {
    const store = createStore();
    store.set(requestWorkflowNodeFieldFocusAtom, { nodeId: "if-else-1", field: "condition" });

    store.set(openWorkflowNodeConfigModalAtom, "node-9");
    expect(store.get(workflowNodeFieldFocusRequestAtom)).toBeNull();
  });
});

describe("workflow node field focus requests", () => {
  test("opens the target node's panel alongside the request", () => {
    const store = createStore();
    store.set(toggleWorkflowInspectorAtom); // collapse

    store.set(requestWorkflowNodeFieldFocusAtom, { nodeId: "email-1", field: "subject" });

    expect(store.get(workflowNodeFieldFocusRequestAtom)).toEqual({
      nodeId: "email-1",
      field: "subject",
    });
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("email-1");
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
    expect(store.get(isWorkflowInspectorCollapsedAtom)).toBe(false);
  });

  test("clearing leaves the panel open and is a no-op when nothing is pending", () => {
    const store = createStore();
    store.set(requestWorkflowNodeFieldFocusAtom, { nodeId: "email-1", field: "body" });

    store.set(clearWorkflowNodeFieldFocusAtom);
    expect(store.get(workflowNodeFieldFocusRequestAtom)).toBeNull();
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("email-1");
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);

    store.set(clearWorkflowNodeFieldFocusAtom);
    expect(store.get(workflowNodeFieldFocusRequestAtom)).toBeNull();
  });

  test("a second request to the same field re-fires (it was cleared in between)", () => {
    const store = createStore();
    store.set(requestWorkflowNodeFieldFocusAtom, { nodeId: "email-1", field: "subject" });
    store.set(clearWorkflowNodeFieldFocusAtom);

    store.set(requestWorkflowNodeFieldFocusAtom, { nodeId: "email-1", field: "subject" });
    expect(store.get(workflowNodeFieldFocusRequestAtom)).toEqual({
      nodeId: "email-1",
      field: "subject",
    });
  });
});

const graphDefinition = () =>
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

describe("deleteWorkflowNodeAtom", () => {
  test("no-ops when there is no definition", () => {
    const store = createStore();
    store.set(deleteWorkflowNodeAtom, "n1");
    expect(store.get(workflowDefinitionAtom)).toBeNull();
  });

  test("refuses to delete the trigger", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    store.set(deleteWorkflowNodeAtom, "trigger-1");
    expect(store.get(workflowDefinitionAtom)?.nodes).toHaveLength(2);
  });

  test("bridges incoming to outgoing edges and preserves sourceHandle", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    store.set(setSelectedWorkflowNodeIdAtom, "n1");
    store.set(openWorkflowNodeConfigModalAtom, "n1");

    store.set(deleteWorkflowNodeAtom, "n1");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.nodes.map((n) => n.id)).toEqual(["n2"]);
    // e1 + e2 dropped; a bridge trigger-1 -> n2 added, carrying e1's sourceHandle.
    const bridge = def.edges.find((e) => e.source === "trigger-1" && e.target === "n2");
    expect(bridge).toBeDefined();
    expect(bridge?.sourceHandle).toBe("true");
    expect(def.edges).toHaveLength(1);
    // Selection falls back to the trigger and the config modal closes.
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("trigger-1");
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(false);
  });
});

describe("appendSendEmailAfterNodeAtom", () => {
  test("no-ops when there is no definition", () => {
    const store = createStore();
    store.set(appendSendEmailAfterNodeAtom, "trigger-1");
    expect(store.get(workflowDefinitionAtom)).toBeNull();
  });

  test("appends a send_email node below the trigger and selects it", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    store.set(appendSendEmailAfterNodeAtom, "trigger-1");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.nodes).toHaveLength(3);
    const added = def.nodes[def.nodes.length - 1];
    expect(added.ui?.position).toEqual({ x: 0, y: 120 });
    expect(def.edges.some((e) => e.source === "trigger-1" && e.target === added.id)).toBe(true);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe(added.id);
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
  });

  test("falls back to a default position when the source node is unknown", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    store.set(appendSendEmailAfterNodeAtom, "missing");

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(added.ui?.position).toEqual({ x: 220, y: 200 });
  });

  test("appends on an If/else branch: the edge carries the branch and the step goes under its leg", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, {
      ...graphDefinition(),
      nodes: [{ id: "if-1", type: "if_else", ui: { position: { x: 220, y: 200 } } }],
      edges: [{ id: "e1", source: "trigger-1", target: "if-1" }],
    } as unknown as TWorkflowDefinition);

    store.set(appendSendEmailAfterNodeAtom, "if-1", "else");

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(def.edges).toContainEqual({
      id: expect.any(String),
      source: "if-1",
      target: added.id,
      sourceHandle: "else",
    });
    expect(added.ui?.position).toEqual({ x: 400, y: 400 });
  });

  test("appends on an empty branch one column beside its neighbour's step, wherever that step was dragged", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, {
      ...graphDefinition(),
      nodes: [
        { id: "if-1", type: "if_else", ui: { position: { x: 220, y: 200 } } },
        { id: "then-step", type: "action", actionType: "send_email", ui: { position: { x: -240, y: 440 } } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "if-1" },
        { id: "e2", source: "if-1", target: "then-step", sourceHandle: "then" },
      ],
    } as unknown as TWorkflowDefinition);

    store.set(appendSendEmailAfterNodeAtom, "if-1", "else");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.nodes[def.nodes.length - 1].ui?.position).toEqual({ x: 120, y: 400 });
  });
});

describe("insertWorkflowStepOnEdgeAtom", () => {
  // trigger → n1 → n2 → n3, one row apart.
  const chain = () =>
    ({
      ...graphDefinition(),
      nodes: [
        { id: "n1", type: "action", ui: { position: { x: 100, y: 100 } } },
        { id: "n2", type: "action", ui: { position: { x: 100, y: 300 } } },
        { id: "n3", type: "action", ui: { position: { x: 100, y: 500 } } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "n1", sourceHandle: "true" },
        { id: "e2", source: "n1", target: "n2" },
        { id: "e3", source: "n2", target: "n3" },
      ],
    }) as unknown as TWorkflowDefinition;

  test("no-ops when there is no definition or the line is unknown", () => {
    const store = createStore();
    store.set(insertWorkflowStepOnEdgeAtom, { edgeId: "e1", stepType: "send_email" });
    expect(store.get(workflowDefinitionAtom)).toBeNull();

    store.set(setWorkflowDefinitionAtom, chain());
    store.set(insertWorkflowStepOnEdgeAtom, { edgeId: "missing", stepType: "send_email" });
    expect(store.get(workflowDefinitionAtom)?.edges).toHaveLength(3);
  });

  test("puts the step between the line's two ends, in the target's place, and moves the rest one row down", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, chain());
    store.set(insertWorkflowStepOnEdgeAtom, { edgeId: "e2", stepType: "http_request" });

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(added.type === "action" && added.actionType).toBe("http_request");
    expect(added.ui?.position).toEqual({ x: 100, y: 300 });
    const position = (id: string) => def.nodes.find((node) => node.id === id)?.ui?.position;
    expect(position("n1")).toEqual({ x: 100, y: 100 });
    expect(position("n2")).toEqual({ x: 100, y: 300 + WORKFLOW_CANVAS_NODE_SPACING.y });
    expect(position("n3")).toEqual({ x: 100, y: 500 + WORKFLOW_CANVAS_NODE_SPACING.y });

    expect(def.edges.some((edge) => edge.id === "e2")).toBe(false);
    expect(def.edges.some((edge) => edge.source === "n1" && edge.target === added.id)).toBe(true);
    expect(def.edges.some((edge) => edge.source === added.id && edge.target === "n2")).toBe(true);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe(added.id);
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
  });

  test("keeps the line's branch on the way in", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, chain());
    store.set(insertWorkflowStepOnEdgeAtom, { edgeId: "e1", stepType: "send_email" });

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(def.edges.find((edge) => edge.target === added.id)?.sourceHandle).toBe("true");
    expect(def.edges.find((edge) => edge.source === added.id)?.sourceHandle).toBeUndefined();
  });

  test("steps saved without a position are pinned where the canvas shows them, and the new one goes between", () => {
    const store = createStore();
    const unpositioned = chain();
    for (const node of unpositioned.nodes) (node as { ui?: unknown }).ui = undefined;
    store.set(setWorkflowDefinitionAtom, unpositioned);
    store.set(workflowFlowNodesAtom, [
      { id: "n1", position: { x: 40, y: 120 }, data: {} },
      { id: "n2", position: { x: 40, y: 240 }, data: {} },
      { id: "n3", position: { x: 40, y: 360 }, data: {} },
    ] as never);
    store.set(insertWorkflowStepOnEdgeAtom, { edgeId: "e2", stepType: "send_email" });

    const def = store.get(workflowDefinitionAtom)!;
    const position = (id: string) => def.nodes.find((node) => node.id === id)?.ui?.position;
    expect(def.nodes[def.nodes.length - 1].ui?.position).toEqual({ x: 40, y: 240 });
    expect(position("n1")).toEqual({ x: 40, y: 120 });
    expect(position("n2")).toEqual({ x: 40, y: 240 + WORKFLOW_CANVAS_NODE_SPACING.y });
  });

  test("a new If/else carries on to the target through Then", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, chain());
    store.set(insertWorkflowStepOnEdgeAtom, {
      edgeId: "e2",
      stepType: "if_else",
      conditionPath: "payload.plan",
    });

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(added.type).toBe("if_else");
    const onward = def.edges.find((edge) => edge.source === added.id);
    expect(onward).toMatchObject({ target: "n2", sourceHandle: "then" });
  });
});

describe("addWorkflowTriggerAtom", () => {
  const emptyDefinition = () =>
    ({
      schemaVersion: 1,
      trigger: null,
      nodes: [],
      edges: [],
      entryNodeId: null,
    }) as unknown as TWorkflowDefinition;

  test("no-ops when there is no definition", () => {
    const store = createStore();
    store.set(addWorkflowTriggerAtom, "response.completed");
    expect(store.get(workflowDefinitionAtom)).toBeNull();
  });

  test("seeds a response.completed trigger, entry point, selection, and opens config", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, emptyDefinition());
    store.set(addWorkflowTriggerAtom, "response.completed");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.trigger?.triggerType).toBe("response.completed");
    expect(getTriggerEndingCardIds(def.trigger)).toEqual([]);
    expect(def.entryNodeId).toBe(def.trigger?.id);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe(def.trigger?.id);
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
  });

  test("no-ops when a trigger already exists", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    store.set(addWorkflowTriggerAtom, "response.completed");

    expect(store.get(workflowDefinitionAtom)?.trigger?.id).toBe("trigger-1");
  });
});

describe("hydrateWorkflowEditorAtom with a trigger-less draft", () => {
  test("leaves the selection empty", () => {
    const store = createStore();
    const triggerlessWorkflow = {
      ...workflow,
      definition: { ...definition, trigger: null, entryNodeId: null },
    } as unknown as TWorkflowResource;
    store.set(hydrateWorkflowEditorAtom, { workflow: triggerlessWorkflow, flowNodes: [], isReadOnly: false });

    expect(store.get(selectedWorkflowNodeIdAtom)).toBeNull();
  });
});

describe("deleteWorkflowNodeAtom bridge without sourceHandle", () => {
  test("omits the handle when the incoming edge has none", () => {
    const store = createStore();
    const def = graphDefinition();
    // trigger-1 -> n1 (handle "true"), n1 -> n2 (no handle), add n2 -> n3.
    def.nodes.push({ id: "n3", type: "action", ui: { position: { x: 300, y: 400 } } } as never);
    def.edges.push({ id: "e3", source: "n2", target: "n3" });
    store.set(setWorkflowDefinitionAtom, def);

    store.set(deleteWorkflowNodeAtom, "n2");

    const next = store.get(workflowDefinitionAtom)!;
    // incoming e2 (no handle) bridges to outgoing e3 -> n1 -> n3 without a sourceHandle.
    const bridge = next.edges.find((e) => e.source === "n1" && e.target === "n3");
    expect(bridge).toBeDefined();
    expect(bridge?.sourceHandle).toBeUndefined();
  });
});

describe("isWorkflowDirtyAtom + markWorkflowDraftSavedAtom", () => {
  test("is clean right after hydrate and dirty after an edit", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });

    expect(store.get(isWorkflowDirtyAtom)).toBe(false);

    store.set(setWorkflowNameAtom, "Renamed");
    expect(store.get(isWorkflowDirtyAtom)).toBe(true);
  });

  test("trailing whitespace the save flow trims anyway does not count as dirty", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });

    store.set(setWorkflowNameAtom, "Hello ");
    expect(store.get(isWorkflowDirtyAtom)).toBe(false);
  });

  test("markWorkflowDraftSavedAtom records the sent draft, so mid-flight edits stay dirty", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "Renamed");
    // Simulates an edit landing while the PATCH for "Renamed" was in flight.
    store.set(setWorkflowDescriptionAtom, "Edited during save");

    store.set(markWorkflowDraftSavedAtom, {
      workflowName: "Renamed",
      workflowDescription: "Desc",
      definition,
    });

    expect(store.get(isWorkflowDirtyAtom)).toBe(true);

    store.set(markWorkflowDraftSavedAtom, {
      workflowName: "Renamed",
      workflowDescription: "Edited during save",
      definition,
    });
    expect(store.get(isWorkflowDirtyAtom)).toBe(false);
  });

  test("definition edits count as dirty", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });

    store.set(setWorkflowDefinitionAtom, (current) =>
      current ? { ...current, edges: [...current.edges] } : current
    );
    // Structurally identical definition stays clean (JSON comparison).
    expect(store.get(isWorkflowDirtyAtom)).toBe(false);

    store.set(setWorkflowDefinitionAtom, (current) =>
      current
        ? { ...current, edges: [{ id: "new-edge", source: "trigger-1", target: "trigger-1" }] }
        : current
    );
    expect(store.get(isWorkflowDirtyAtom)).toBe(true);
  });
});

describe("workflow save error", () => {
  test("a successful save clears the failed state in the same write as lastSavedAt", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "Renamed");
    // save() records the failure against the signature of the draft it actually sent.
    store.set(setWorkflowSaveErrorAtom, {
      draftSignature: store.get(workflowDraftSignatureAtom),
      kind: "unreachable",
      detail: null,
    });

    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(true);

    store.set(markWorkflowDraftSavedAtom, {
      workflowName: "Renamed",
      workflowDescription: "Desc",
      definition,
    });

    expect(store.get(workflowSaveErrorAtom)).toBeNull();
    expect(store.get(workflowLastSavedAtAtom)).not.toBeNull();
    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(false);
  });

  test("reverting the draft clears the alarm without a save", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "Renamed");
    const failedError = {
      draftSignature: store.get(workflowDraftSignatureAtom),
      kind: "unreachable",
      detail: null,
    } as const;
    store.set(setWorkflowSaveErrorAtom, failedError);

    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(true);

    // Nothing is unsaved any more, so nothing should still read "Save failed".
    store.set(setWorkflowNameAtom, workflow.name);
    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(false);
    expect(store.get(workflowSaveErrorAtom)).toEqual(failedError);
  });

  test("the failed state is scoped to the draft that failed", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "Renamed");
    store.set(setWorkflowSaveErrorAtom, {
      draftSignature: store.get(workflowDraftSignatureAtom),
      kind: "rejected",
      detail: "Name must be between 1 and 120 characters.",
    });
    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(true);

    // Editing past the failed draft — here clearing the name — means nothing was attempted for the
    // new draft, so the stale rejection must not keep the pill red and mask the "Not saved" state.
    store.set(setWorkflowNameAtom, "");
    expect(store.get(hasWorkflowSaveFailedAtom)).toBe(false);
    // The error object itself is untouched; the autosave retry guard still reads its signature.
    expect(store.get(workflowSaveErrorAtom)).not.toBeNull();
  });

  test("a redundant clear does not churn editor state", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    const before = store.get(workflowEditorAtom);

    store.set(setWorkflowSaveErrorAtom, null);

    expect(store.get(workflowEditorAtom)).toBe(before);
  });
});

describe("workflowDraftInvalidAtom", () => {
  const sendableDefinition = {
    entryNodeId: "trigger",
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: [],
    edges: [],
  } as unknown as TWorkflowDefinition;
  // A filter reading an output a Create invite step no longer has: the API refuses this definition.
  const refusedDefinition = {
    ...sendableDefinition,
    nodes: [
      {
        id: "only-new",
        type: "filter",
        config: {
          condition: {
            id: "g",
            connector: "and",
            conditions: [
              { id: "c", left: { path: "steps.invite.created" }, operator: "equals", right: true },
            ],
          },
        },
      },
    ],
  } as unknown as TWorkflowDefinition;
  const hydrate = (status: TWorkflowResource["status"], draftDefinition: TWorkflowDefinition) => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: { ...workflow, status, definition: draftDefinition },
      flowNodes: [],
      isReadOnly: false,
    });
    return store;
  };

  test("is null before hydration and for a draft autosave can send", () => {
    expect(createStore().get(workflowDraftInvalidAtom)).toBeNull();
    expect(hydrate("draft", sendableDefinition).get(workflowDraftInvalidAtom)).toBeNull();
  });

  test("a blank name keeps one reason object while the name stays blank", () => {
    const store = hydrate("draft", sendableDefinition);
    store.set(setWorkflowNameAtom, "");
    const reason = store.get(workflowDraftInvalidAtom);
    expect(reason).toEqual({ code: "name_required" });

    store.set(setWorkflowNameAtom, "  ");
    expect(store.get(workflowDraftInvalidAtom)).toBe(reason);
  });

  test("a refused definition keeps one reason object while the name is typed", () => {
    const store = hydrate("draft", refusedDefinition);
    const reason = store.get(workflowDraftInvalidAtom);
    expect(reason).toEqual({ code: "definition", detail: expect.any(String) });

    store.set(setWorkflowNameAtom, "Hello again");
    expect(store.get(workflowDraftInvalidAtom)).toBe(reason);
  });

  test("an enabled workflow's definition is not checked, its name is", () => {
    const store = hydrate("enabled", refusedDefinition);
    expect(store.get(workflowDraftInvalidAtom)).toBeNull();

    store.set(setWorkflowNameAtom, "");
    expect(store.get(workflowDraftInvalidAtom)).toEqual({ code: "name_required" });
  });
});

describe("workflowDraftSignatureAtom", () => {
  test("changes with any editable field and is stable otherwise", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow, flowNodes: [], isReadOnly: false });
    const hydrated = store.get(workflowDraftSignatureAtom);

    store.set(setWorkflowNameAtom, "Renamed");
    const renamed = store.get(workflowDraftSignatureAtom);
    expect(renamed).not.toBe(hydrated);

    store.set(setWorkflowDescriptionAtom, "Edited");
    const described = store.get(workflowDraftSignatureAtom);
    expect(described).not.toBe(renamed);

    // Untrimmed on purpose: this identifies a draft, it does not decide dirtiness. Compared against
    // the signature taken immediately before the whitespace edit — comparing against `renamed`
    // would pass on the description edit alone and pin nothing about trimming.
    store.set(setWorkflowNameAtom, "Renamed ");
    expect(store.get(workflowDraftSignatureAtom)).not.toBe(described);
  });
});

describe("workflowValidityAtom", () => {
  const executableDefinition = {
    schemaVersion: 1,
    trigger: {
      id: "trigger-1",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "cm9zr4mps000008l8btfy1vtz", endingCardIds: [] },
    },
    nodes: [
      {
        id: "email-1",
        type: "action",
        actionType: "send_email",
        config: {
          to: "jane@example.com",
          from: "noreply@example.com",
          replyTo: [],
          subject: "Thanks",
          body: "Thanks for your response.",
          attachResponseData: false,
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger-1", target: "email-1" }],
    entryNodeId: "trigger-1",
  } as unknown as TWorkflowDefinition;

  const executableWorkflow = {
    ...workflow,
    definition: executableDefinition,
  };

  test("is ready when the name is set, the definition is executable, and the survey resolves", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });

    expect(store.get(workflowValidityAtom)).toEqual({
      isNameValid: true,
      isDefinitionExecutable: true,
      hasBoundTriggerSurvey: true,
      isReady: true,
    });
  });

  test("an empty name makes the workflow not ready", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowNameAtom, "   ");

    const validity = store.get(workflowValidityAtom);
    expect(validity.isNameValid).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("an incomplete send_email node makes the definition not executable", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(setWorkflowDefinitionAtom, (current) =>
      current
        ? {
            ...current,
            nodes: current.nodes.map((node) =>
              node.type === "action" && node.actionType === "send_email"
                ? { ...node, config: { ...node.config, to: "" } }
                : node
            ),
          }
        : current
    );

    const validity = store.get(workflowValidityAtom);
    expect(validity.isDefinitionExecutable).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("an unresolved trigger survey makes the workflow not ready", () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, { workflow: executableWorkflow, flowNodes: [], isReadOnly: false });
    store.set(hasBoundTriggerSurveyAtom, false);

    const validity = store.get(workflowValidityAtom);
    expect(validity.isDefinitionExecutable).toBe(true);
    expect(validity.hasBoundTriggerSurvey).toBe(false);
    expect(validity.isReady).toBe(false);
  });

  test("a trigger-less draft is not executable", () => {
    const store = createStore();
    const triggerless = {
      ...workflow,
      definition: { ...executableDefinition, trigger: null, nodes: [], edges: [], entryNodeId: null },
    } as unknown as TWorkflowResource;
    store.set(hydrateWorkflowEditorAtom, { workflow: triggerless, flowNodes: [], isReadOnly: false });

    expect(store.get(workflowValidityAtom).isDefinitionExecutable).toBe(false);
  });
});

describe("workflowValidationProblemsAtom", () => {
  const executableEmailNode = () => ({
    id: "email-1",
    type: "action",
    actionType: "send_email",
    config: {
      to: "jane@example.com",
      from: "noreply@example.com",
      replyTo: [],
      subject: "Thanks",
      body: "Thanks for your response.",
      attachResponseData: false,
    },
  });

  const executableDefinition = (overrides: Partial<TWorkflowDefinition> = {}) =>
    ({
      schemaVersion: 1,
      trigger: {
        id: "trigger-1",
        type: "trigger",
        triggerType: "response.completed",
        config: { surveyId: "cm9zr4mps000008l8btfy1vtz", endingCardIds: [] },
      },
      nodes: [executableEmailNode()],
      edges: [{ id: "e1", source: "trigger-1", target: "email-1" }],
      entryNodeId: "trigger-1",
      ...overrides,
    }) as unknown as TWorkflowDefinition;

  const hydrate = (store: ReturnType<typeof createStore>, definition: TWorkflowDefinition) => {
    store.set(hydrateWorkflowEditorAtom, {
      workflow: { ...workflow, definition },
      flowNodes: [],
      isReadOnly: false,
    });
  };

  test("a ready workflow has no problems (empty exactly when workflowValidityAtom is ready)", () => {
    const store = createStore();
    hydrate(store, executableDefinition());

    expect(store.get(workflowValidationProblemsAtom)).toEqual([]);
    expect(store.get(workflowValidityAtom).isReady).toBe(true);
  });

  test("an empty name yields name_missing", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(setWorkflowNameAtom, "   ");

    expect(store.get(workflowValidationProblemsAtom)).toEqual([{ code: "name_missing", field: "name" }]);
    expect(store.get(workflowValidityAtom).isReady).toBe(false);
  });

  test("an unresolved trigger survey yields trigger_survey_unbound", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_survey_unbound", field: "trigger.config.surveyId" },
    ]);
  });

  test("a trigger-less draft collapses into exactly one trigger_missing", () => {
    const store = createStore();
    hydrate(store, executableDefinition({ trigger: null, nodes: [], edges: [], entryNodeId: null }));
    // The builder page reports the survey unbound while there is no trigger; trigger_missing
    // already says everything, so no trigger_survey_unbound problem should pile on.
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_missing", field: "trigger" },
    ]);
    expect(store.get(workflowValidityAtom).isReady).toBe(false);
  });

  test("a weekday Schedule trigger with no day yields trigger_schedule_no_days on the trigger", () => {
    const store = createStore();
    hydrate(
      store,
      executableDefinition({
        trigger: {
          id: "trigger-1",
          type: "trigger",
          triggerType: "schedule",
          config: { timeZone: "UTC", schedule: { type: "days_of_week", days: [], time: "09:00" } },
        },
      })
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_schedule_no_days", field: "trigger.config.schedule.days" },
    ]);
  });

  test("a trigger without a next step yields trigger_not_connected", () => {
    const store = createStore();
    hydrate(store, executableDefinition({ nodes: [], edges: [] }));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "trigger_not_connected", field: "edges" },
    ]);
  });

  test("empty send_email content collapses into one step_incomplete per step", () => {
    const store = createStore();
    const emptyEmail = executableEmailNode();
    emptyEmail.config = { ...emptyEmail.config, to: "", subject: "", body: "" };
    hydrate(store, executableDefinition({ nodes: [emptyEmail] } as Partial<TWorkflowDefinition>));

    // Three empty fields (to/subject/body) count as one unfinished step, not three errors.
    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "step_incomplete", field: "nodes.0.config" },
    ]);
  });

  test("a fixed email's body with another Variable than a Create invite link says so", () => {
    const store = createStore();
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      to: { type: "variable", ref: "response.q1" },
      body: "<p>Hi #recall:response.q1/fallback:#</p>",
    } as unknown as typeof email.config;
    hydrate(store, executableDefinition({ nodes: [email] } as Partial<TWorkflowDefinition>));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "email_body_not_fixed", field: "nodes.0.config" },
    ]);
  });

  test("a link whose target is another Variable says so", () => {
    const store = createStore();
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      body: '<p><a href="#recall:response.q1/fallback:#">Open</a></p>',
    };
    hydrate(store, executableDefinition({ nodes: [email] } as Partial<TWorkflowDefinition>));

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "email_link_target_invalid", field: "nodes.0.config" },
    ]);
  });

  test("a step's output in the link parameters of an invite a fixed email sends says so, on the invite", () => {
    const store = createStore();
    const http = {
      id: "http-1",
      type: "action",
      actionType: "http_request",
      config: {
        method: "GET",
        url: "https://api.example.com/customer",
        queryParameters: [],
        headers: [],
        body: "",
        responseMode: "wait",
        continueOnError: false,
      },
    };
    const invite = {
      id: "invite-1",
      type: "action",
      actionType: "create_invite",
      config: {
        surveyId: "cm9zr4mps000008l8btfy1vtz",
        embeddedData: [],
        contact: null,
        onContactNotFound: "reject",
        externalReference: "",
        expiry: { type: "never" },
        linkParameters: [{ key: "source", value: "#recall:steps.http-1.status/fallback:#" }],
      },
    };
    const email = executableEmailNode();
    email.config = {
      ...email.config,
      to: { type: "variable", ref: "response.q1" },
      body: "<p>#recall:steps.invite-1.surveyInviteLink/fallback:#</p>",
    } as unknown as typeof email.config;
    hydrate(
      store,
      executableDefinition({
        nodes: [http, invite, email],
        edges: [
          { id: "e1", source: "trigger-1", target: "http-1" },
          { id: "e2", source: "http-1", target: "invite-1" },
          { id: "e3", source: "invite-1", target: "email-1" },
        ],
      } as unknown as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([
      { code: "create_invite_fixed_email_link_parameter", field: "nodes.1.config" },
    ]);
  });

  test("a cycle yields flow_invalid", () => {
    const store = createStore();
    const secondEmail = { ...executableEmailNode(), id: "email-2" };
    hydrate(
      store,
      executableDefinition({
        nodes: [executableEmailNode(), secondEmail],
        edges: [
          { id: "e1", source: "trigger-1", target: "email-1" },
          { id: "e2", source: "email-1", target: "email-2" },
          { id: "e3", source: "email-2", target: "email-1" },
        ],
      } as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([{ code: "flow_invalid", field: "edges" }]);
  });

  test("an if_else step runs, and its empty branches are no problem (ENG-7176)", () => {
    const store = createStore();
    const ifElseNode = {
      id: "ifelse-1",
      type: "if_else",
      config: {
        condition: {
          id: "group-1",
          connector: "and",
          conditions: [{ id: "c1", left: { path: "response.email" }, operator: "exists" }],
        },
      },
    };
    hydrate(
      store,
      executableDefinition({
        nodes: [ifElseNode],
        edges: [{ id: "e1", source: "trigger-1", target: "ifelse-1" }],
      } as Partial<TWorkflowDefinition>)
    );

    expect(store.get(workflowValidationProblemsAtom)).toEqual([]);
    expect(store.get(workflowValidityAtom).isReady).toBe(true);
  });

  test("independent problems accumulate, so the count matches what the user must fix", () => {
    const store = createStore();
    hydrate(store, executableDefinition());
    store.set(setWorkflowNameAtom, "");
    store.set(hasBoundTriggerSurveyAtom, false);

    expect(store.get(workflowValidationProblemsAtom).map((problem) => problem.code)).toEqual([
      "name_missing",
      "trigger_survey_unbound",
    ]);
  });
});

describe("deriveWorkflowValidation", () => {
  test("without a definition (editor not hydrated) only the name is checked and isReady stays false", () => {
    const unnamed = deriveWorkflowValidation({
      workflowName: "",
      definition: null,
      hasBoundTriggerSurvey: true,
    });
    expect(unnamed.problems).toEqual([{ code: "name_missing", field: "name" }]);
    expect(unnamed.validity.isReady).toBe(false);

    // An empty problem list is NOT readiness while unhydrated: isReady is structurally
    // "definition present AND nothing to fix", so the two can never disagree once hydrated.
    const named = deriveWorkflowValidation({
      workflowName: "n",
      definition: null,
      hasBoundTriggerSurvey: false,
    });
    expect(named.problems).toEqual([]);
    expect(named.validity).toEqual({
      isNameValid: true,
      isDefinitionExecutable: false,
      hasBoundTriggerSurvey: false,
      isReady: false,
    });
  });
});

describe("deriveTriggerEndingProblems", () => {
  test("no problem while every configured ending still exists (or none are configured)", () => {
    expect(deriveTriggerEndingProblems(["end-1", "end-2"], ["end-1", "end-2", "end-3"])).toEqual([]);
    // Empty endingCardIds = "all endings" mode; nothing to go stale.
    expect(deriveTriggerEndingProblems([], [])).toEqual([]);
  });

  test("stale endings collapse into one trigger_ending_not_found problem", () => {
    expect(deriveTriggerEndingProblems(["end-1", "gone-1", "gone-2"], ["end-1"])).toEqual([
      { code: "trigger_ending_not_found", field: "trigger.config.endingCardIds" },
    ]);
  });
});

describe("Webhook trigger (ENG-7182)", () => {
  const emptyDefinition = () =>
    ({
      schemaVersion: 1,
      trigger: null,
      nodes: [],
      edges: [],
      entryNodeId: null,
    }) as unknown as TWorkflowDefinition;

  test("the trigger picker seeds a Webhook trigger with nothing to configure", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, emptyDefinition());

    store.set(addWorkflowTriggerAtom, "webhook");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.trigger).toMatchObject({ type: "trigger", triggerType: "webhook", config: {} });
    expect(def.entryNodeId).toBe(def.trigger?.id);
    expect(store.get(isWorkflowNodeConfigModalOpenAtom)).toBe(true);
  });

  test("a Webhook workflow has no survey to pick, so no survey problem", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "Post-call survey",
      definition: {
        schemaVersion: 1,
        trigger: { id: "t", type: "trigger", triggerType: "webhook", config: {} },
        nodes: [],
        edges: [],
        entryNodeId: "t",
      } as unknown as TWorkflowDefinition,
      hasBoundTriggerSurvey: false,
    });

    expect(problems.map((problem) => problem.code)).not.toContain("trigger_survey_unbound");
  });
});

describe("HTTP request readiness (ENG-7182)", () => {
  const webhookWithHttp = (config: Record<string, unknown>) =>
    ({
      schemaVersion: 1,
      trigger: { id: "t", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "call",
          type: "action",
          actionType: "http_request",
          config: {
            method: "POST",
            url: "https://api.example.com",
            queryParameters: [],
            headers: [],
            body: null,
            responseMode: "wait",
            continueOnError: false,
            ...config,
          },
        },
      ],
      edges: [{ id: "e", source: "t", target: "call" }],
      entryNodeId: "t",
    }) as unknown as TWorkflowDefinition;

  test("a Webhook draft waits for the expected payload check without reporting a missing payload", () => {
    const pending = deriveWorkflowValidation({
      workflowName: "Order notification",
      definition: webhookWithHttp({}),
      hasBoundTriggerSurvey: false,
    });
    expect(pending.problems).toEqual([]);
    expect(pending.validity.isReady).toBe(false);
  });

  test("a Webhook draft needs its expected payload before it can be enabled", () => {
    const draft = {
      workflowName: "Order notification",
      definition: webhookWithHttp({}),
      hasBoundTriggerSurvey: false,
    };

    const missing = deriveWorkflowValidation({ ...draft, hasExpectedPayload: false });
    expect(missing.problems).toEqual([
      { code: "trigger_expected_payload_missing", field: "trigger.expectedPayload" },
    ]);
    expect(missing.validity.isReady).toBe(false);

    const configured = deriveWorkflowValidation({ ...draft, hasExpectedPayload: true });
    expect(configured.problems).toEqual([]);
    expect(configured.validity.isReady).toBe(true);
  });

  test("a stored secret header, read back without its id, is no problem", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "n",
      definition: webhookWithHttp({ headers: [{ name: "Authorization", secret: true, isSet: true }] }),
      hasBoundTriggerSurvey: true,
    });
    expect(problems).toEqual([]);
  });

  test("an unfinished HTTP request is its own problem, not the email step's", () => {
    const { problems } = deriveWorkflowValidation({
      workflowName: "n",
      definition: webhookWithHttp({ url: "" }),
      hasBoundTriggerSurvey: true,
    });
    expect(problems).toEqual([{ code: "step_needs_setup", field: "nodes.0.config" }]);
  });
});

describe("appendWorkflowStepAfterNodeAtom", () => {
  test("adds an HTTP request step that waits for the answer and fails the run on error", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());

    store.set(appendWorkflowStepAfterNodeAtom, { sourceNodeId: "n2", stepType: "http_request" });

    const def = store.get(workflowDefinitionAtom)!;
    const added = def.nodes[def.nodes.length - 1];
    expect(added).toMatchObject({
      type: "action",
      actionType: "http_request",
      config: { method: "POST", url: "", queryParameters: [], headers: [], responseMode: "wait" },
    });
    expect(def.edges).toContainEqual({ id: expect.any(String), source: "n2", target: added.id });
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe(added.id);
  });

  test("adds an If/else with one condition on the given Variable", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());

    store.set(appendWorkflowStepAfterNodeAtom, {
      sourceNodeId: "n2",
      stepType: "if_else",
      conditionPath: "payload.channel",
    });

    const added = store.get(workflowDefinitionAtom)!.nodes.at(-1)!;
    expect(added).toMatchObject({
      type: "if_else",
      config: {
        condition: {
          connector: "and",
          conditions: [{ left: { path: "payload.channel" }, operator: "isSet" }],
        },
      },
    });
  });

  test("adds nothing once the workflow has 25 steps", () => {
    const store = createStore();
    const full = {
      ...graphDefinition(),
      nodes: Array.from({ length: 25 }, (_, index) => ({ id: `n${index}`, type: "action" })),
    } as unknown as TWorkflowDefinition;
    store.set(setWorkflowDefinitionAtom, full);
    expect(store.get(canAddWorkflowStepAtom)).toBe(false);

    store.set(appendWorkflowStepAfterNodeAtom, { sourceNodeId: "n24", stepType: "send_email" });

    expect(store.get(workflowDefinitionAtom)?.nodes).toHaveLength(25);
  });

  test("a workflow under 25 steps can add one", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, graphDefinition());
    expect(store.get(canAddWorkflowStepAtom)).toBe(true);
  });
});

describe("deleting an If/else", () => {
  const branchedDefinition = () =>
    ({
      schemaVersion: 1,
      entryNodeId: "trigger-1",
      trigger: { id: "trigger-1", type: "trigger" },
      nodes: [
        { id: "before", type: "action" },
        { id: "if-1", type: "if_else" },
        { id: "then-1", type: "action" },
        { id: "then-2", type: "action" },
        { id: "else-1", type: "action" },
      ],
      edges: [
        { id: "e0", source: "trigger-1", target: "before" },
        { id: "e1", source: "before", target: "if-1" },
        { id: "e2", source: "if-1", target: "then-1", sourceHandle: "then" },
        { id: "e3", source: "then-1", target: "then-2" },
        { id: "e4", source: "if-1", target: "else-1", sourceHandle: "else" },
      ],
    }) as unknown as TWorkflowDefinition;

  test("removes its branches with it and leaves the step before it as the end", () => {
    const store = createStore();
    store.set(setWorkflowDefinitionAtom, branchedDefinition());

    store.set(deleteWorkflowNodeAtom, "if-1");

    const def = store.get(workflowDefinitionAtom)!;
    expect(def.nodes.map((node) => node.id)).toEqual(["before"]);
    expect(def.edges.map((edge) => edge.id)).toEqual(["e0"]);
  });

  test("counts the steps on its branches for the confirmation", () => {
    expect(countStepsOnBranches(branchedDefinition(), "if-1")).toBe(3);
    expect(countStepsOnBranches(branchedDefinition(), "before")).toBe(0);
  });
});

describe("step clipboard", () => {
  const chain = () =>
    ({
      ...graphDefinition(),
      nodes: [
        { id: "n1", type: "action", ui: { position: { x: 100, y: 100 } } },
        { id: "n2", type: "action", ui: { position: { x: 100, y: 300 } } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "n1" },
        { id: "e2", source: "n1", target: "n2" },
      ],
    }) as unknown as TWorkflowDefinition;

  const loaded = () => {
    const store = createStore();
    store.set(hydrateWorkflowEditorAtom, {
      workflow: { ...workflow, definition: chain() },
      flowNodes: [],
      isReadOnly: false,
    });
    return store;
  };

  test("cut fades the step and every step after it; Escape (cancel) puts them back", () => {
    const store = loaded();
    store.set(cutWorkflowStepAtom, "n1");
    expect([...store.get(cutWorkflowStepIdsAtom)]).toEqual(["n1", "n2"]);
    store.set(cancelWorkflowStepCutAtom);
    expect(store.get(cutWorkflowStepIdsAtom).size).toBe(0);
  });

  test("the clipboard holds one thing: a new cut or a copy puts the previous cut back", () => {
    const store = loaded();
    store.set(cutWorkflowStepAtom, "n1");
    store.set(cutWorkflowStepAtom, "n2");
    expect([...store.get(cutWorkflowStepIdsAtom)]).toEqual(["n2"]);
    store.set(copyWorkflowStepAtom, "n2");
    expect(store.get(cutWorkflowStepIdsAtom).size).toBe(0);
    expect(store.get(workflowStepClipboardAtom)?.mode).toBe("copy");
  });

  test("the trigger can't be cut or copied", () => {
    const store = loaded();
    store.set(cutWorkflowStepAtom, "trigger-1");
    store.set(copyWorkflowStepAtom, "trigger-1");
    expect(store.get(workflowStepClipboardAtom)).toBeNull();
  });

  test("pasting a cut moves it, opens it and empties the clipboard; a copy stays for another paste", () => {
    const store = loaded();
    store.set(cutWorkflowStepAtom, "n2");
    const moved = store.set(pasteWorkflowStepsAtom, { target: { edgeId: "e1" }, copyLabel: () => "copy" });
    expect(moved).toEqual({ ok: true, stepCount: 1, mode: "cut" });
    const def = store.get(workflowDefinitionAtom)!;
    expect(def.edges.some((edge) => edge.source === "trigger-1" && edge.target === "n2")).toBe(true);
    expect(def.edges.some((edge) => edge.source === "n2" && edge.target === "n1")).toBe(true);
    expect(store.get(selectedWorkflowNodeIdAtom)).toBe("n2");
    expect(store.get(workflowStepClipboardAtom)).toBeNull();

    store.set(copyWorkflowStepAtom, "n1");
    store.set(pasteWorkflowStepsAtom, { target: { sourceNodeId: "n1" }, copyLabel: () => "copy" });
    store.set(pasteWorkflowStepsAtom, { target: { sourceNodeId: "n1" }, copyLabel: () => "copy" });
    expect(store.get(workflowDefinitionAtom)!.nodes).toHaveLength(4);
  });
});
