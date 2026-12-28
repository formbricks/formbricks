import {
  branchDefinition,
  buildDefinition,
  emailNode,
  ifElseNode,
  t,
} from "./__mocks__/definition-to-flow-fixtures";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { WORKFLOW_CANVAS_START_POSITION } from "./canvas-geometry";
import {
  WORKFLOW_BRANCH_NODE_TYPE,
  reorganizeWorkflowDefinition,
  snapWorkflowNodePosition,
  updateNodePosition,
  withBranchLegOffsets,
  workflowDefinitionToFlowEdges,
  workflowDefinitionToFlowNodes,
} from "./definition-to-flow";

const switchNode = (id: string, caseNames: string[]) =>
  ({
    id,
    type: "switch",
    config: {
      left: { path: "payload.customer.tier" },
      cases: caseNames.map((name, index) => ({
        id: `${id}-case-${index}`,
        name,
        operator: "equals",
        right: name.toLowerCase(),
      })),
    },
    ui: { position: { x: 0, y: 0 } },
  }) as TWorkflowDefinition["nodes"][number];

describe("withBranchLegOffsets", () => {
  // trigger → if-1; Then → email-a; Else → if-2 (Then → email-b, Else → email-c), auto-laid out.
  const nestedFlow = () => {
    const definition = reorganizeWorkflowDefinition(
      buildDefinition({
        nodes: [
          ifElseNode("if-1"),
          emailNode("email-a"),
          ifElseNode("if-2"),
          emailNode("email-b"),
          emailNode("email-c"),
        ],
        edges: [
          { id: "e1", source: "trigger-1", target: "if-1" },
          { id: "e2", source: "if-1", target: "if-2", sourceHandle: "else" },
          { id: "e3", source: "if-1", target: "email-a", sourceHandle: "then" },
          { id: "e4", source: "if-2", target: "email-b", sourceHandle: "then" },
          { id: "e5", source: "if-2", target: "email-c", sourceHandle: "else" },
        ],
      })
    );
    return { definition, nodes: workflowDefinitionToFlowNodes(definition, t) };
  };
  const legsById = (nodes: ReturnType<typeof withBranchLegOffsets>) =>
    Object.fromEntries(nodes.map((node) => [node.id, node.data.legOffsets]));

  test("puts each leg of a fork straight above its branch's first step after auto layout", () => {
    const { definition, nodes } = nestedFlow();
    expect(legsById(withBranchLegOffsets(nodes, definition.edges))).toEqual({
      "trigger-1": undefined,
      // Then's step is one and a half columns left of the If/else: its sibling If/else is two wide.
      "if-1": [-360, 180],
      "if-2": [-180, 180],
      "email-a": undefined,
      "email-b": undefined,
      "email-c": undefined,
    });
  });

  test("follows a branch's step the user dragged, so its line stays straight", () => {
    const { definition, nodes } = nestedFlow();
    const dragged = nodes.map((node) =>
      node.id === "email-a" ? { ...node, position: { x: -300, y: 460 } } : node
    );
    expect(legsById(withBranchLegOffsets(dragged, definition.edges))["if-1"]).toEqual([-520, 180]);
  });

  test("holds a fork's legs still while a branch's step is being moved onto a `+`", () => {
    const { definition, nodes } = nestedFlow();
    const emailA = nodes.find((node) => node.id === "email-a")!;
    const dragged = nodes.map((node) =>
      node.id === "email-a" ? { ...node, position: { x: 600, y: 460 } } : node
    );
    const frozen = { id: "email-a", position: emailA.position };
    expect(legsById(withBranchLegOffsets(dragged, definition.edges, "vertical", frozen))["if-1"]).toEqual([
      -360, 180,
    ]);
  });

  test("gives an empty branch its own leg beside the other one", () => {
    const definition = branchDefinition();
    const nodes = workflowDefinitionToFlowNodes(definition, t).map((node) =>
      node.id === "email-a" ? { ...node, position: { x: -180, y: 200 } } : node
    );
    // if-1 sits at x 0; Then's step at -180; Else is empty.
    expect(legsById(withBranchLegOffsets(nodes, definition.edges))["if-1"]).toEqual([-180, 180]);
  });

  test("leaves steps without branches untouched", () => {
    const definition = buildDefinition();
    const nodes = workflowDefinitionToFlowNodes(definition, t);
    const next = withBranchLegOffsets(nodes, definition.edges);
    expect(next[0]).toBe(nodes[0]);
    expect(next[1]).toBe(nodes[1]);
  });
});

describe("Switch on the canvas", () => {
  // trigger → route; Gold → email-g, the unnamed case and Default empty.
  const routing = () =>
    buildDefinition({
      nodes: [switchNode("route", ["Gold", " "]), emailNode("email-g")],
      edges: [
        { id: "e-trigger", source: "trigger-1", target: "route" },
        { id: "e-gold", source: "route", target: "email-g", sourceHandle: "route-case-0" },
      ],
    });

  test("projects a Switch as a branch node with one labelled path per case and Default, in order", () => {
    const route = workflowDefinitionToFlowNodes(routing(), t).find((node) => node.id === "route");

    expect(route?.type).toBe(WORKFLOW_BRANCH_NODE_TYPE);
    expect(route?.data.branches.map(({ handle, label }) => ({ handle, label }))).toEqual([
      { handle: "route-case-0", label: "Gold" },
      // A case without a name yet reads by its number.
      { handle: "route-case-1", label: "workspace.workflows.switch_case_name_default" },
      { handle: "default", label: "workspace.workflows.switch_default" },
    ]);
    expect(route?.data.emptyBranches).toEqual(["route-case-1", "default"]);
    expect(route?.data.canAppendStep).toBe(false);
  });

  test("draws the edges out of a Switch as branch edges", () => {
    expect(workflowDefinitionToFlowEdges(routing()).find((edge) => edge.id === "e-gold")).toMatchObject({
      type: "branch",
      sourceHandle: "route-case-0",
    });
  });

  test("auto layout puts each case's branch in its own column, left to right, Default last", () => {
    const def = buildDefinition({
      nodes: [switchNode("route", ["Gold", "Silver"]), emailNode("email-d"), emailNode("email-g")],
      edges: [
        { id: "e1", source: "trigger-1", target: "route" },
        { id: "e2", source: "route", target: "email-d", sourceHandle: "default" },
        { id: "e3", source: "route", target: "email-g", sourceHandle: "route-case-0" },
      ],
    });

    const next = reorganizeWorkflowDefinition(def);
    const positions = Object.fromEntries(next.nodes.map((node) => [node.id, node.ui?.position]));
    // Three columns centered under the Switch: Gold, Silver (empty), Default.
    expect(positions).toEqual({
      route: { x: 220, y: 200 },
      "email-g": { x: -140, y: 400 },
      "email-d": { x: 580, y: 400 },
    });
  });
});

describe("workflowDefinitionToFlowNodes fallback", () => {
  test("places a step without ui.position where the tree layout puts it", () => {
    const base = buildDefinition();
    const triggerWithoutUi = { ...base.trigger, ui: undefined };
    const def = { ...base, trigger: triggerWithoutUi } as TWorkflowDefinition;
    const nodes = workflowDefinitionToFlowNodes(def, t);
    expect(nodes[0].position).toEqual(snapWorkflowNodePosition(WORKFLOW_CANVAS_START_POSITION));
    // A step that has a position keeps it.
    expect(nodes[1].position).toEqual(def.nodes[0].ui?.position);
  });
});

describe("trigger-less draft definitions", () => {
  const emptyDefinition = buildDefinition({
    trigger: null,
    nodes: [],
    edges: [],
    entryNodeId: null,
  });

  test("project to zero flow nodes and edges", () => {
    expect(workflowDefinitionToFlowNodes(emptyDefinition, t)).toEqual([]);
    expect(workflowDefinitionToFlowEdges(emptyDefinition)).toEqual([]);
  });

  test("updateNodePosition and reorganize are no-op safe", () => {
    expect(updateNodePosition(emptyDefinition, "anything", { x: 1, y: 1 }).trigger).toBeNull();
    expect(reorganizeWorkflowDefinition(emptyDefinition).trigger).toBeNull();
  });
});

describe("step Variables in If/else summaries", () => {
  // Interpolates the words, so the test reads the names the summary was given.
  const tWithValues = ((key: string, values?: Record<string, unknown>) =>
    `${key} ${JSON.stringify(values ?? {})}`) as unknown as TFunction;

  const definition = () =>
    buildDefinition({
      nodes: [
        { ...emailNode("crm"), label: "Log the visit in the CRM" },
        {
          ...ifElseNode("if-1"),
          config: {
            condition: {
              id: "g",
              connector: "and",
              conditions: [
                { id: "c1", left: { path: "steps.crm.body.json.club" }, operator: "equals", right: "Mitte" },
              ],
            },
          },
        } as TWorkflowDefinition["nodes"][number],
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "crm" },
        { id: "e2", source: "crm", target: "if-1" },
      ],
    });

  test("the chip names the field and its step, as the chip in a field does, never the step's id", () => {
    const node = workflowDefinitionToFlowNodes(definition(), tWithValues).find((item) => item.id === "if-1");
    const chips = node?.data.summaryParts?.filter((part) => part.kind === "reference");
    expect(chips?.map((part) => (part.kind === "reference" ? part.chip.label : ""))).toEqual([
      "body.json.club · Log the visit in the CRM",
    ]);
  });

  test("the plain summary, the card's tooltip, names the field and the step", () => {
    const node = workflowDefinitionToFlowNodes(definition(), tWithValues).find((item) => item.id === "if-1");
    expect(node?.data.summary).toContain("body.json.club · Log the visit in the CRM");
    expect(node?.data.summary).not.toContain("steps.crm");
  });

  test("a Create invite output reads by its name and its step, so a step in between can't hide which", () => {
    const withInvite = buildDefinition({
      nodes: [
        {
          id: "invite",
          type: "action",
          actionType: "create_invite",
          label: "Order invite",
          config: {
            surveyId: "",
            distributionId: "",
            embeddedData: [],
            contact: null,
            onContactNotFound: "reject",
            externalReference: "",
            expiry: { type: "never" },
            linkParameters: [],
          },
        },
        emailNode("email"),
        {
          ...ifElseNode("filter-1"),
          type: "filter",
          config: {
            condition: {
              id: "g",
              connector: "and",
              conditions: [
                { id: "c1", left: { path: "steps.invite.isNewInvite" }, operator: "equals", right: true },
              ],
            },
          },
        },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "invite" },
        { id: "e2", source: "invite", target: "email" },
        { id: "e3", source: "email", target: "filter-1" },
      ],
    });
    const node = workflowDefinitionToFlowNodes(withInvite, tWithValues).find(
      (item) => item.id === "filter-1"
    );
    const chips = node?.data.summaryParts?.filter((part) => part.kind === "reference");
    expect(chips?.map((part) => (part.kind === "reference" ? part.chip.label : ""))).toEqual([
      "workspace.workflows.create_invite_output_created {} · Order invite",
    ]);
  });
});
