import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurveySummaryMeta } from "./surveySummary";

const survey: TSurvey = {
  ...surveyFlowFixture,
  blocks: [
    {
      id: "block1",
      name: "Feedback",
      elements: ["q1", "q2", "q3"].map((id) => ({
        id,
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: id },
        required: false,
        inputType: "text" as const,
        charLimit: { enabled: false },
      })),
    },
  ],
};

const completed = {
  id: "completed",
  data: { q1: "a", q2: "b", q3: "c" },
  updatedAt: new Date(),
  contact: null,
  contactAttributes: {},
  language: "en",
  ttc: { q1: 5000, q2: 5000, q3: 4800, _total: 14800 },
  finished: true,
};
const partial = { ...completed, id: "partial", finished: false, data: { q1: "a" }, ttc: { q1: 2000 } };

describe("getSurveySummaryMeta time to complete", () => {
  test("returns zero when all responses are partial", () => {
    expect(getSurveySummaryMeta(survey, [partial], 1, []).ttcAverage).toBe(0);
  });

  test("counts partial responses as starts and drop-offs but excludes their time", () => {
    const responses = [completed, partial, { ...completed, id: "second", ttc: { q1: 9000 } }];
    expect(getSurveySummaryMeta(survey, responses, 3, [])).toMatchObject({
      totalResponses: 3,
      completedResponses: 2,
      dropOffCount: 1,
      ttcAverage: 7000,
    });
  });

  test("counts a block once and skips completed responses without timing", () => {
    const untimed = { ...completed, id: "untimed", ttc: {} };
    expect(getSurveySummaryMeta(survey, [completed, untimed], 2, []).ttcAverage).toBe(5000);
  });
});
