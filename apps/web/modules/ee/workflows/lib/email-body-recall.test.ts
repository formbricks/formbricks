import { describe, expect, test } from "vitest";
import { getStepOutputRecallGroups, getSurveyInfoRecallGroup } from "./email-body-recall";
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
            path: "steps.invite.surveyInviteLink",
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
        options: [
          { id: "steps.invite.surveyInviteLink", label: "link · Invite the customer", type: "variable" },
        ],
      },
    ]);
  });

  test("offers nothing when no earlier step gives a value", () => {
    expect(getStepOutputRecallGroups([], t)).toEqual([]);
  });
});

describe("getSurveyInfoRecallGroup", () => {
  const surveyInfo = (names: string[]): TWorkflowVariableGroup => ({
    kind: "response",
    section: "surveyInfo",
    options: names.map((name) => ({
      path: `response.${name}`,
      label: name,
      typeHint: "text",
      isPickable: true,
    })),
  });

  test("offers the values the survey recall picker leaves out: server-only and Workflows-only ones", () => {
    const groups = [
      surveyInfo(["responseId", "responseLink", "country", "durationSeconds", "url", "utmSource"]),
    ];

    expect(getSurveyInfoRecallGroup(groups, t)).toEqual([
      {
        label: "workspace.surveys.edit.flow.survey_info",
        options: [
          { id: "response.responseId", label: "responseId", type: "variable" },
          { id: "response.responseLink", label: "responseLink", type: "variable" },
          { id: "response.country", label: "country", type: "variable" },
          { id: "response.durationSeconds", label: "durationSeconds", type: "variable" },
        ],
      },
    ]);
  });

  test("adds no group when there is no Survey info, as for a Webhook or Schedule trigger", () => {
    expect(getSurveyInfoRecallGroup([], t)).toEqual([]);
  });
});
