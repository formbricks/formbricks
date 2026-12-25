import { definition, graphDefinition, workflow } from "./__mocks__/editor-fixtures";
import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import { type TWorkflowDefinition, type TWorkflowResource } from "@formbricks/workflows";
import {
  appendSendEmailAfterNodeAtom,
  canEditWorkflowDefinitionAtom,
  canMutateCanvasAtom,
  clearWorkflowNodeFieldFocusAtom,
  closeWorkflowNodeConfigModalAtom,
  deleteWorkflowNodeAtom,
  hydrateWorkflowEditorAtom,
  isCanvasLockedAtom,
  isWorkflowInspectorCollapsedAtom,
  isWorkflowNodeConfigModalOpenAtom,
  isWorkflowSavingAtom,
  isWorkflowSnapToCanvasEnabledAtom,
  isWorkflowTransitioningAtom,
  openWorkflowNodeConfigModalAtom,
  requestWorkflowNodeFieldFocusAtom,
  selectedWorkflowNodeIdAtom,
  setSelectedWorkflowNodeIdAtom,
  setWorkflowAtom,
  setWorkflowDefinitionAtom,
  setWorkflowDescriptionAtom,
  setWorkflowNameAtom,
  setWorkflowSavingAtom,
  setWorkflowSnapToCanvasEnabledAtom,
  setWorkflowTransitioningAtom,
  toggleWorkflowInspectorAtom,
  workflowAtom,
  workflowDefinitionAtom,
  workflowDescriptionAtom,
  workflowFlowNodesAtom,
  workflowNameAtom,
  workflowNodeFieldFocusRequestAtom,
} from "./editor";

const workflowWithStatus = (status: string) => ({ ...workflow, status }) as unknown as TWorkflowResource;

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
