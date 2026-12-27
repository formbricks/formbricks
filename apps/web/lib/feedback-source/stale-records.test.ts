import { describe, expect, test, vi } from "vitest";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { createStaleRecordCheck } from "./stale-records";
import type { TFeedbackRecordSurvey } from "./transform";

vi.mock("server-only", () => ({}));

const survey = {
  id: "survey-1",
  blocks: [
    {
      id: "b1",
      name: "Block",
      elements: [
        { id: "text", type: "openText" },
        { id: "multi", type: "multipleChoiceMulti", choices: [{ id: "a" }, { id: "b" }] },
        { id: "matrix", type: "matrix", rows: [{ id: "row-1" }], columns: [] },
        { id: "ranking", type: "ranking", choices: [{ id: "a" }] },
        { id: "form", type: "formFields", fields: [{ id: "company" }, { id: "role" }] },
      ],
    },
  ],
} as unknown as Pick<TFeedbackRecordSurvey, "id" | "blocks">;

const mapping = (elementId: string, surveyId = "survey-1") =>
  ({ surveyId, elementId }) as TFeedbackSourceFormbricksMapping;

const record = (fieldId: string, groupId?: string) => ({ field_id: fieldId, field_group_id: groupId });

const isStale = (mapped: string[], published: string[], held: ReturnType<typeof record>) =>
  createStaleRecordCheck(
    survey,
    mapped.map((id) => mapping(id)),
    published.map((id) => record(id))
  )(held);

describe("createStaleRecordCheck", () => {
  test("a record that is still published is never stale", () => {
    expect(isStale(["text"], ["text"], record("text"))).toBe(false);
  });

  test.each([
    ["a dropped answer", ["text"], record("text")],
    ["a deselected option", ["multi"], record("multi__a", "multi")],
    ["a deselected write-in, which is no option of the survey", ["multi"], record("multi__typed", "multi")],
    ["a cleared matrix row", ["matrix"], record("matrix__row-1", "matrix")],
    ["an option no longer ranked", ["ranking"], record("ranking__a", "ranking")],
    [
      "a cleared form field",
      [toFormFieldPath("form", "role")],
      record(toFormFieldPath("form", "role"), "form"),
    ],
  ])("%s is stale", (_name, mapped, held) => {
    expect(isStale(mapped, [], held)).toBe(true);
  });

  // Each is missing from the published records for another reason than its answer being gone.
  test.each([
    ["a question that is not mapped", ["text"], record("multi__a", "multi")],
    ["a question the survey no longer has", ["gone"], record("gone")],
    ["a matrix row the survey no longer has", ["matrix"], record("matrix__row-9", "matrix")],
    ["a ranked option the survey no longer has", ["ranking"], record("ranking__z", "ranking")],
    [
      "a form field that is not mapped",
      [toFormFieldPath("form", "company"), "form"],
      record(toFormFieldPath("form", "role"), "form"),
    ],
  ])("the record of %s is kept", (_name, mapped, held) => {
    expect(isStale(mapped, [], held)).toBe(false);
  });

  test("a mapping of another survey does not count", () => {
    expect(createStaleRecordCheck(survey, [mapping("text", "survey-2")], [])(record("text"))).toBe(false);
  });
});
