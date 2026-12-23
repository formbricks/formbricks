import { buildRun, step } from "./__mocks__/run-detail-rows-fixtures";
import { createInstance } from "i18next";
import { assert, expect, test } from "vitest";
import { ZWorkflowDefinition } from "@formbricks/workflows";
import enUS from "@/locales/en-US.json";
import { describeRunConditions } from "./run-condition-results";
import { toRunDetailRows } from "./run-detail-rows";

test("If/else run detail names the invite output and the step that produced it", async () => {
  const t = await createInstance().init({
    lng: "en-US",
    resources: { "en-US": { translation: enUS } },
    interpolation: { prefix: "{", suffix: "}" },
  });
  const definition = ZWorkflowDefinition.parse({
    schemaVersion: 1,
    entryNodeId: "trigger",
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes: [
      {
        id: "invite",
        type: "action",
        actionType: "create_invite",
        label: "Invite B",
        config: { surveyId: "" },
      },
      {
        id: "branch",
        type: "if_else",
        config: {
          condition: {
            id: "group",
            connector: "and",
            conditions: [
              {
                id: "found",
                left: { path: "steps.invite.isContactFound" },
                operator: "equals",
                right: false,
              },
            ],
          },
        },
      },
    ],
    edges: [
      { id: "first", source: "trigger", target: "invite" },
      { id: "second", source: "invite", target: "branch" },
    ],
  });
  const run = buildRun({
    steps: [
      step({ stepId: "invite", stepType: "create_invite" }),
      step({
        stepId: "branch",
        stepType: "if_else",
        detail: { kind: "if_else", branch: "else", conditions: [{ id: "found", matched: false }] },
      }),
    ],
  });

  const [, , row] = toRunDetailRows(run, definition, t);
  assert(row.kind === "if_else");
  expect(describeRunConditions(row.conditions, t, new Map())).toEqual([
    { id: "found", text: "Is contact found · Invite B is false (not matched)" },
  ]);
});
