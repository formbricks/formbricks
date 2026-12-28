import { definition, graphDefinition, workflow } from "./__mocks__/editor-fixtures";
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
  deleteWorkflowNodeAtom,
  hasWorkflowSaveFailedAtom,
  hydrateWorkflowEditorAtom,
  insertWorkflowStepOnEdgeAtom,
  isWorkflowDirtyAtom,
  isWorkflowNodeConfigModalOpenAtom,
  markWorkflowDraftSavedAtom,
  selectedWorkflowNodeIdAtom,
  setWorkflowDefinitionAtom,
  setWorkflowDescriptionAtom,
  setWorkflowNameAtom,
  setWorkflowSaveErrorAtom,
  workflowDefinitionAtom,
  workflowDraftInvalidAtom,
  workflowDraftSignatureAtom,
  workflowEditorAtom,
  workflowFlowNodesAtom,
  workflowLastSavedAtAtom,
  workflowSaveErrorAtom,
} from "./editor";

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
