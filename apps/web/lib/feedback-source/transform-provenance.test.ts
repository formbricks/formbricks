import { describe, expect, test } from "vitest";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import type { TResponse } from "@formbricks/types/responses";
import {
  ZSurveyMultipleChoiceMultiElement,
  ZSurveyMultipleChoiceSingleElement,
  ZSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { type TFeedbackRecordSurvey, transformResponseToFeedbackRecords } from "./transform";

const now = new Date("2026-12-06T10:00:00Z");
const element = ZSurveyMultipleChoiceMultiElement.parse({
  id: "multi",
  type: "multipleChoiceMulti",
  required: false,
  headline: { default: "What needs improving?" },
  choices: [
    { id: "blue", label: { default: "Blue" } },
    { id: "other", label: { default: "Other" } },
  ],
});
const survey: TFeedbackRecordSurvey = {
  id: "survey",
  name: "Provenance",
  type: "link",
  languages: [],
  blocks: [{ id: "block", name: "Feedback", elements: [element] }],
};
const mapping: TFeedbackSourceFormbricksMapping = {
  id: "mapping",
  createdAt: now,
  feedbackSourceId: "source",
  workspaceId: "workspace",
  surveyId: survey.id,
  elementId: element.id,
  hubFieldType: "categorical",
  customFieldLabel: null,
};
const response: TResponse = {
  id: "response",
  surveyId: survey.id,
  createdAt: now,
  updatedAt: now,
  contact: null,
  contactAttributes: null,
  finished: true,
  data: { multi: ["Blue", "Blue"] },
  variables: {},
  tags: [],
  meta: { choiceIds: { multi: ["blue", "other"] } },
  singleUseId: null,
  language: "default",
};

describe("collected choice identity at the Hub feedback-record boundary", () => {
  test("keeps a write-in distinct from a canned selection with identical text", () => {
    const records = transformResponseToFeedbackRecords(response, survey, [mapping], "tenant");

    expect(
      records.map((record) => [record.value_id, record.value_text, record.metadata?.answer_origin])
    ).toEqual([
      ["blue", "Blue", "choice"],
      ["other", "Blue", "write_in"],
    ]);
  });

  test("an ambiguous legacy slot cannot overwrite a confirmed write-in during Hub upsert", () => {
    const renamed = {
      ...survey,
      blocks: [
        {
          ...survey.blocks[0],
          elements: [
            {
              ...element,
              choices: [
                { id: "blue", label: { default: "Azure" } },
                { id: "other", label: { default: "Other" } },
              ],
            },
          ],
        },
      ],
    };
    const records = transformResponseToFeedbackRecords(
      {
        ...response,
        data: { multi: ["Old blue", "Actual written feedback"] },
        meta: { choiceIds: { multi: [null, "other"] } },
      },
      renamed,
      [mapping],
      "tenant"
    );

    expect(new Set(records.map((record) => record.field_id)).size).toBe(2);
    expect(records.find((record) => record.metadata?.answer_origin === "write_in")).toMatchObject({
      value_text: "Actual written feedback",
      value_id: "other",
    });
    expect(records.find((record) => record.metadata?.answer_origin === "unknown")?.value_id).toBeUndefined();
  });

  test("single and ranking write-ins survive deleting Other and keep their original content", () => {
    const remainingChoices = [
      { id: "blue", label: { default: "Blue" } },
      { id: "red", label: { default: "Red" } },
    ];
    const single = ZSurveyMultipleChoiceSingleElement.parse({
      ...element,
      type: "multipleChoiceSingle",
      choices: remainingChoices,
    });
    const ranking = ZSurveyRankingElement.parse({ ...element, type: "ranking", choices: remainingChoices });
    const withElement = (replacement: typeof single | typeof ranking): TFeedbackRecordSurvey => ({
      ...survey,
      blocks: [{ ...survey.blocks[0], elements: [replacement] }],
    });
    const singleRecords = transformResponseToFeedbackRecords(
      { ...response, data: { multi: "Blue" }, meta: { choiceIds: { multi: ["other"] } } },
      withElement(single),
      [mapping],
      "tenant"
    );
    expect(singleRecords).toHaveLength(1);
    expect(singleRecords[0]).toMatchObject({
      value_text: "Blue",
      value_id: "other",
      metadata: { answer_origin: "write_in" },
    });

    const rankedRecords = transformResponseToFeedbackRecords(
      {
        ...response,
        data: { multi: ["Unknown old selection", "Blue"] },
        meta: { choiceIds: { multi: [null, "other"] } },
      },
      withElement(ranking),
      [mapping],
      "tenant"
    );
    expect(rankedRecords).toHaveLength(2);
    expect(new Set(rankedRecords.map((record) => record.field_id)).size).toBe(2);
    expect(rankedRecords[1]).toMatchObject({
      value_number: 2,
      metadata: { question_type: "ranking", answer_origin: "write_in", other_text: "Blue" },
    });
    expect(rankedRecords[1].value_text).toBeUndefined();
    expect(rankedRecords[0].metadata?.answer_origin).toBe("unknown");
  });
});
