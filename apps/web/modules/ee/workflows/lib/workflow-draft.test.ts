import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { checkWorkflowDraft } from "./workflow-draft";

const trigger = { id: "trigger", type: "trigger", triggerType: "webhook", config: {} };
const valid = { entryNodeId: "trigger", trigger, nodes: [], edges: [] } as unknown as TWorkflowDefinition;
// A filter reading an output a Create invite step no longer has (`created`, now `isNewInvite`).
const staleVariable = {
  ...valid,
  nodes: [
    {
      id: "only-new",
      type: "filter",
      config: {
        condition: {
          id: "g",
          connector: "and",
          conditions: [{ id: "c", left: { path: "steps.invite.created" }, operator: "equals", right: true }],
        },
      },
    },
  ],
} as unknown as TWorkflowDefinition;

describe("checkWorkflowDraft", () => {
  test("a named, valid draft is sent with its parsed definition", () => {
    const checked = checkWorkflowDraft({
      workflowName: "Welcome",
      definition: valid,
      includeDefinition: true,
    });
    expect(checked).toEqual({ definition: expect.objectContaining({ entryNodeId: "trigger" }) });
  });

  test("an empty name can't be sent", () => {
    expect(checkWorkflowDraft({ workflowName: "  ", definition: valid, includeDefinition: true })).toEqual({
      invalid: { code: "name_required" },
    });
  });

  test("a definition the API would refuse can't be sent, with the schema's reason", () => {
    const checked = checkWorkflowDraft({
      workflowName: "Welcome",
      definition: staleVariable,
      includeDefinition: true,
    });
    expect(checked).toEqual({ invalid: { code: "definition", detail: expect.any(String) } });
  });

  test("an enabled workflow sends no definition, so its draft isn't checked", () => {
    expect(
      checkWorkflowDraft({ workflowName: "Welcome", definition: staleVariable, includeDefinition: false })
    ).toEqual({ definition: undefined });
  });
});
