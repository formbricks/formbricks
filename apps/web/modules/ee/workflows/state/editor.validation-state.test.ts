import { graphDefinition, workflow } from "./__mocks__/editor-fixtures";
import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import { type TWorkflowDefinition } from "@formbricks/workflows";
import {
  addWorkflowTriggerAtom,
  appendWorkflowStepAfterNodeAtom,
  canAddWorkflowStepAtom,
  cancelWorkflowStepCutAtom,
  copyWorkflowStepAtom,
  countStepsOnBranches,
  cutWorkflowStepAtom,
  cutWorkflowStepIdsAtom,
  deleteWorkflowNodeAtom,
  deriveTriggerEndingProblems,
  deriveWorkflowValidation,
  hydrateWorkflowEditorAtom,
  isWorkflowNodeConfigModalOpenAtom,
  pasteWorkflowStepsAtom,
  selectedWorkflowNodeIdAtom,
  setWorkflowDefinitionAtom,
  workflowDefinitionAtom,
  workflowStepClipboardAtom,
} from "./editor";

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
