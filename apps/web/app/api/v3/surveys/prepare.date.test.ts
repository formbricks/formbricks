import { describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { serializeV3SurveyResource } from "./serializers";

vi.mock("server-only", () => ({}));

describe("v3 date display type", () => {
  test("preserves dropdowns when creating a survey", () => {
    const date = {
      id: "birthday",
      type: "date",
      headline: { "en-US": "Birthday" },
      required: true,
      format: "M-d-y",
      displayType: "dropdowns",
    };
    const create = prepareV3SurveyCreateInput({
      workspaceId: surveyFlowFixture.workspaceId,
      name: "Dates",
      blocks: [{ name: "Dates", elements: [date] }],
    });

    expect(create).toMatchObject({
      ok: true,
      document: { blocks: [{ elements: [{ displayType: "dropdowns" }] }] },
    });
  });

  test("accepts unchanged GET blocks with a dropdowns date on PATCH", () => {
    const survey = structuredClone(surveyFlowFixture);
    const date = survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.type === TSurveyElementTypeEnum.Date);
    if (!date) throw new Error("Expected a date in the survey flow fixture");
    date.displayType = "dropdowns";

    const { blocks } = serializeV3SurveyResource(survey, {
      actorContext: { enforced: false, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
      gates: { entitled: false, ready: false },
      ownerName: null,
    });
    const patch = prepareV3SurveyPatchInput(survey, { blocks });
    expect(patch).toMatchObject({ ok: true, document: { blocks: survey.blocks } });
  });
});
