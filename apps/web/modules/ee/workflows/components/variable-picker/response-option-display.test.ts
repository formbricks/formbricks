import { createInstance } from "i18next";
import { expect, test } from "vitest";
import { getWorkflowVariableGroupLabel } from "./response-option-display";

const t = await createInstance().init({ lng: "cimode" });

test("variables identify their trigger, response section or named upstream step", () => {
  expect(
    getWorkflowVariableGroupLabel({ kind: "payload", hasSample: true, truncated: false, options: [] }, t)
  ).toBe("workspace.workflows.variable_group_payload");
  expect(getWorkflowVariableGroupLabel({ kind: "schedule", options: [] }, t)).toBe(
    "workspace.workflows.schedule_trigger"
  );
  expect(getWorkflowVariableGroupLabel({ kind: "response", section: "embeddedData", options: [] }, t)).toBe(
    "common.embedded_data"
  );
  expect(
    getWorkflowVariableGroupLabel(
      { kind: "step", stepId: "invite", stepType: "create_invite", stepLabel: "Follow up", options: [] },
      t
    )
  ).toBe("workspace.workflows.create_invite · Follow up");
});
