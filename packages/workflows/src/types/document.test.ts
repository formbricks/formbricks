import { makeLogger } from "../__mocks__/logger";
import { describe, expect, test } from "vitest";
import { toProblemResponse } from "../errors";
import {
  ZWorkflowChildNode,
  ZWorkflowDefinitionBase,
  ZWorkflowDefinitionInputStrict,
  ZWorkflowNode,
} from "./document";

// ENG-3081: a node is picked by its `type`, so a malformed node reports what is wrong inside it rather
// than one `invalid_union` ("Invalid input") for the whole node.

const draftWith = (nodes: unknown[]) => ({ trigger: null, entryNodeId: null, nodes, edges: [] });

/** An If/else step without its condition group: valid `type`, broken `config`. */
const ifElseWithoutCondition = { id: "check", type: "if_else", config: {} };

const issuesOf = (result: {
  success: boolean;
  error?: { issues: { code: string; path: PropertyKey[] }[] };
}) => (result.error?.issues ?? []).map(({ code, path }) => ({ code, path: path.map(String).join(".") }));

describe("workflow node unions", () => {
  test("a malformed step reports the field inside it, not a bare invalid_union on the node", () => {
    const issues = issuesOf(ZWorkflowDefinitionBase.safeParse(draftWith([ifElseWithoutCondition])));

    expect(issues).toEqual([{ code: "invalid_type", path: "nodes.0.config.condition" }]);
  });

  test("the strict definition the MCP tools parse reports the same field", () => {
    const issues = issuesOf(ZWorkflowDefinitionInputStrict.safeParse(draftWith([ifElseWithoutCondition])));

    expect(issues).toEqual([{ code: "invalid_type", path: "nodes.0.config.condition" }]);
  });

  test("an unknown step type is reported on the node's type", () => {
    const issues = issuesOf(ZWorkflowChildNode.safeParse({ id: "x", type: "trigger_typo", config: {} }));

    expect(issues).toEqual([{ code: "invalid_union", path: "type" }]);
  });

  test("a malformed trigger in the node union reports the field inside the trigger", () => {
    const issues = issuesOf(
      ZWorkflowNode.safeParse({
        id: "trigger",
        type: "trigger",
        triggerType: "response.completed",
        config: {},
      })
    );

    expect(issues).toEqual([{ code: "invalid_type", path: "config.surveyId" }]);
  });

  test("each node type still parses through ZWorkflowNode", () => {
    const condition = {
      id: "g",
      connector: "and",
      conditions: [{ id: "c", left: { path: "response.q1" }, operator: "isSet" }],
    };
    const nodes = [
      { id: "t", type: "trigger", triggerType: "webhook", config: {} },
      { id: "i", type: "if_else", config: { condition } },
      { id: "f", type: "filter", config: { condition } },
      {
        id: "s",
        type: "switch",
        config: {
          left: { path: "response.q1" },
          cases: [
            { id: "a", name: "A", operator: "equals", right: "a" },
            { id: "b", name: "B", operator: "equals", right: "b" },
          ],
        },
      },
      {
        id: "h",
        type: "action",
        actionType: "http_request",
        config: { method: "GET", url: "https://example.com" },
      },
    ];

    for (const node of nodes) {
      expect(ZWorkflowNode.safeParse(node).error?.issues).toBeUndefined();
    }
  });

  test("the v3 problem response names the field inside the step", async () => {
    const parsed = ZWorkflowDefinitionBase.safeParse(draftWith([ifElseWithoutCondition]));
    if (parsed.success) throw new Error("expected the parse to fail");
    const logger = makeLogger();

    const res = toProblemResponse(parsed.error, { requestId: "req_1", instance: "/x", logger });
    const body = (await res.json()) as { invalid_params: { name: string; reason: string }[] };

    expect(body.invalid_params.map(({ name }) => name)).toEqual(["nodes.0.config.condition"]);
    expect(body.invalid_params[0]?.reason).not.toBe("Invalid input");
  });
});
