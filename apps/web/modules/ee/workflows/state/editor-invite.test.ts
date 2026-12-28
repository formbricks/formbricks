import { expect, test } from "vitest";
import { ZWorkflowDefinition } from "@formbricks/workflows";
import { getWorkflowValidationProblemFocusTarget } from "@/modules/ee/workflows/lib/display";
import { deriveWorkflowValidation } from "./editor";

test("a Create survey invite step without a survey points its problem at the Survey picker", () => {
  const definition = ZWorkflowDefinition.parse({
    schemaVersion: 1,
    entryNodeId: "trigger",
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "response.completed",
      config: { surveyId: "v9aohwvk1n3e0gms8p2q6lwt", endingCardIds: [] },
    },
    nodes: [{ id: "invite", type: "action", actionType: "create_invite", config: { surveyId: "" } }],
    edges: [{ id: "edge", source: "trigger", target: "invite" }],
  });

  const { problems } = deriveWorkflowValidation({
    workflowName: "Follow-up survey",
    definition,
    hasBoundTriggerSurvey: true,
  });

  expect(problems).toEqual([{ code: "create_invite_survey_missing", field: "nodes.0.config" }]);
  expect(getWorkflowValidationProblemFocusTarget(problems[0], definition)).toEqual({
    nodeId: "invite",
    field: "surveyId",
  });
});
