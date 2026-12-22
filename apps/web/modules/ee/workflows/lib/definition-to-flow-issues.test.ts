import { createInstance } from "i18next";
import { expect, test } from "vitest";
import { ZWorkflowDefinition } from "@formbricks/workflows";
import { workflowDefinitionToFlowNodes } from "./definition-to-flow";

const t = await createInstance().init({ lng: "cimode" });

test.each([
  {
    actionType: "create_invite",
    blank: { surveyId: "" },
    filled: { surveyId: "u9aohwvk1n3e0gms8p2q6lwt" },
    label: "workspace.workflows.create_invite_survey_placeholder",
  },
  {
    actionType: "http_request",
    blank: { method: "POST", url: "" },
    filled: { method: "POST", url: "https://example.com/events" },
    label: "workspace.workflows.http_request_unconfigured",
  },
])("flags $actionType until its required field is filled", ({ actionType, blank, filled, label }) => {
  const issue = (config: typeof blank) => {
    const definition = ZWorkflowDefinition.parse({
      schemaVersion: 1,
      entryNodeId: "trigger",
      trigger: {
        id: "trigger",
        type: "trigger",
        triggerType: "response.completed",
        config: { surveyId: "v9aohwvk1n3e0gms8p2q6lwt", endingCardIds: [] },
      },
      nodes: [{ id: "step", type: "action", actionType, config }],
      edges: [{ id: "edge", source: "trigger", target: "step" }],
    });
    return workflowDefinitionToFlowNodes(definition, t)[1].data.issue;
  };

  expect(issue(blank)).toEqual({ severity: "setup", label });
  expect(issue(filled)).toBeNull();
});
