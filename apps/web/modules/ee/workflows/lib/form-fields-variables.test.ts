import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { collectElementLabels } from "../hooks/use-trigger-survey-picker";
import { getSurveyVariableOperatorOptions } from "./survey-condition-operators";
import { buildWorkflowVariableGroups } from "./variable-picker";

const t = ((key: string) => key) as unknown as TFunction;

const survey = {
  id: "survey_1",
  blocks: [
    {
      id: "b1",
      elements: [
        {
          id: "form",
          type: "formFields",
          code: "q1",
          required: true,
          headline: { default: "Your account" },
          fields: [
            { id: "name", code: "q1_1", inputType: "text", required: true, label: { default: "Name" } },
            { id: "seats", code: "seats", inputType: "number", required: false, label: { default: "Seats" } },
          ],
        },
      ],
    },
  ],
  embeddedFields: [],
} as unknown as TSurvey;

const definition: TWorkflowDefinition = {
  schemaVersion: 1,
  trigger: {
    id: "trigger",
    type: "trigger",
    triggerType: "response.completed",
    config: { surveyId: "survey_1", endingCardIds: [] },
  },
  nodes: [{ id: "email", type: "send_email", config: { to: "", subject: "", body: "" } }],
  edges: [{ id: "e1", source: "trigger", target: "email" }],
  entryNodeId: "trigger",
} as unknown as TWorkflowDefinition;

describe("a form's fields as workflow Variables", () => {
  test("each field is a Variable of its own, never the form as a whole", () => {
    const [questions] = buildWorkflowVariableGroups({
      definition,
      nodeId: "email",
      sampleVariables: null,
      survey,
    });
    expect(questions.options.map(({ path, typeHint, code }) => ({ path, typeHint, code }))).toEqual([
      { path: "response.form.name", typeHint: "text", code: "q1.1" },
      { path: "response.form.seats", typeHint: "number", code: "seats" },
    ]);
    expect(questions.options[0].label).toContain("Name");
  });

  test("a condition compares a field like a free text question of its input type", () => {
    const operators = (path: string) =>
      getSurveyVariableOperatorOptions(path, survey, t)?.map(({ value }) => value) ?? null;
    expect(operators("response.form.name")).toContain("contains");
    expect(operators("response.form.name")).not.toContain("isNotSet");
    expect(operators("response.form.seats")).toEqual(expect.arrayContaining(["isGreaterThan", "isNotSet"]));
    expect(operators("response.form.gone")).toBeNull();
  });

  test("a stored path shows the field's label", () => {
    expect(collectElementLabels(survey.blocks, "default").get("form.seats")).toBe("Seats");
  });
});
