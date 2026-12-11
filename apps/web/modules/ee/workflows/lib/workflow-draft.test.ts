import { describe, expect, test } from "vitest";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { checkWorkflowDraft, isSameInvalidWorkflowDraft, isWorkflowNameMissing } from "./workflow-draft";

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
    const checked = checkWorkflowDraft({ workflowName: "Welcome", definition: valid, status: "draft" });
    expect(checked).toEqual({ definition: expect.objectContaining({ entryNodeId: "trigger" }) });
  });

  test("an empty name can't be sent", () => {
    expect(checkWorkflowDraft({ workflowName: "  ", definition: valid, status: "draft" })).toEqual({
      invalid: { code: "name_required" },
    });
  });

  test("a definition the API would refuse can't be sent, with the schema's reason", () => {
    const checked = checkWorkflowDraft({
      workflowName: "Welcome",
      definition: staleVariable,
      status: "draft",
    });
    expect(checked).toEqual({ invalid: { code: "definition", detail: expect.any(String) } });
  });

  test("an enabled workflow sends no definition, so its draft isn't checked", () => {
    expect(
      checkWorkflowDraft({ workflowName: "Welcome", definition: staleVariable, status: "enabled" })
    ).toEqual({ definition: undefined });
  });

  test.each(["draft", "disabled", "archived"] as const)(
    "a %s workflow's definition is checked and sent",
    (status) => {
      expect(checkWorkflowDraft({ workflowName: "Welcome", definition: staleVariable, status })).toEqual({
        invalid: { code: "definition", detail: expect.any(String) },
      });
      expect(checkWorkflowDraft({ workflowName: "Welcome", definition: valid, status })).toEqual({
        definition: expect.objectContaining({ entryNodeId: "trigger" }),
      });
    }
  );

  test("an enabled workflow still needs a name", () => {
    expect(checkWorkflowDraft({ workflowName: "", definition: valid, status: "enabled" })).toEqual({
      invalid: { code: "name_required" },
    });
  });
});

describe("isWorkflowNameMissing", () => {
  test("a blank name is missing, any other is not", () => {
    expect(isWorkflowNameMissing("")).toBe(true);
    expect(isWorkflowNameMissing(" \t ")).toBe(true);
    expect(isWorkflowNameMissing(" Welcome ")).toBe(false);
  });
});

describe("isSameInvalidWorkflowDraft", () => {
  test("two reasons with the same code and detail are the same, whatever their objects", () => {
    expect(isSameInvalidWorkflowDraft({ code: "name_required" }, { code: "name_required" })).toBe(true);
    expect(
      isSameInvalidWorkflowDraft({ code: "definition", detail: "x" }, { code: "definition", detail: "x" })
    ).toBe(true);
    expect(isSameInvalidWorkflowDraft(null, null)).toBe(true);
  });

  test("a different code, detail or a missing reason is not the same", () => {
    expect(isSameInvalidWorkflowDraft({ code: "name_required" }, { code: "definition" })).toBe(false);
    expect(
      isSameInvalidWorkflowDraft({ code: "definition", detail: "x" }, { code: "definition", detail: "y" })
    ).toBe(false);
    expect(isSameInvalidWorkflowDraft({ code: "name_required" }, null)).toBe(false);
    expect(isSameInvalidWorkflowDraft(null, { code: "name_required" })).toBe(false);
  });
});
