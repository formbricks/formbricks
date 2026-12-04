import { describe, expect, test } from "vitest";
import { getStepOutputRecallGroups } from "./email-body-recall";
import type { TWorkflowVariableGroup } from "./variable-picker";

const t = ((key: string) => (key === "workspace.workflows.create_invite" ? "Create invite" : key)) as never;

describe("getStepOutputRecallGroups", () => {
  test("offers each earlier step's outputs to the survey recall picker, under the step's heading", () => {
    const groups: TWorkflowVariableGroup[] = [
      {
        kind: "response",
        section: "questions",
        options: [{ path: "response.q1", label: "q1", typeHint: "text", isPickable: true }],
      },
      {
        kind: "step",
        stepId: "invite",
        stepType: "create_invite",
        stepLabel: "Invite the customer",
        options: [
          {
            path: "steps.invite.link",
            label: "link",
            chipLabel: "link · Invite the customer",
            typeHint: "text",
            isPickable: true,
          },
          { path: "steps.invite.list", label: "list", typeHint: "text", isPickable: false },
        ],
      },
    ];

    expect(getStepOutputRecallGroups(groups, t)).toEqual([
      {
        label: "Create invite · Invite the customer",
        options: [{ id: "steps.invite.link", label: "link · Invite the customer", type: "variable" }],
      },
    ]);
  });

  test("offers nothing when no earlier step gives a value", () => {
    expect(getStepOutputRecallGroups([], t)).toEqual([]);
  });
});
