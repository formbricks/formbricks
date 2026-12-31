import { describe, expect, test, vi } from "vitest";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import type { TResponseData } from "@formbricks/types/responses";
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
        { id: "matrix", type: "matrix", rows: [{ id: "speed" }, { id: "price" }], columns: [] },
        { id: "ranking", type: "ranking", choices: [{ id: "a" }] },
        { id: "form", type: "formFields", fields: [{ id: "company" }, { id: "role" }] },
      ],
    },
  ],
} as unknown as Pick<TFeedbackRecordSurvey, "id" | "blocks">;

const mapping = (elementId: string, surveyId = "survey-1") =>
  ({ surveyId, elementId }) as TFeedbackSourceFormbricksMapping;

const record = (fieldId: string, groupId?: string) => ({ field_id: fieldId, field_group_id: groupId });

const isStale = (
  mapped: string[],
  data: TResponseData,
  published: ReturnType<typeof record>[],
  held: ReturnType<typeof record>
) =>
  createStaleRecordCheck(
    survey,
    data,
    mapped.map((id) => mapping(id)),
    published
  )(held);

const COMPANY = toFormFieldPath("form", "company");
const ROLE = toFormFieldPath("form", "role");

describe("createStaleRecordCheck", () => {
  test("a record that is still published is never stale", () => {
    expect(isStale(["text"], { text: "hi" }, [record("text")], record("text"))).toBe(false);
  });

  test.each([
    ["a dropped answer", ["text"], {}, [], record("text")],
    [
      "a deselected option",
      ["multi"],
      { multi: ["B"] },
      [record("multi__b", "multi")],
      record("multi__a", "multi"),
    ],
    ["the last deselected option", ["multi"], { multi: [] }, [], record("multi__a", "multi")],
    ["a write-in that was removed", ["multi"], {}, [], record("multi__typed", "multi")],
    [
      "a cleared matrix row",
      ["matrix"],
      { matrix: { Speed: "Good", Price: "" } },
      [record("matrix__speed", "matrix")],
      record("matrix__price", "matrix"),
    ],
    ["an option no longer ranked", ["ranking"], {}, [], record("ranking__a", "ranking")],
    ["a cleared form field", [ROLE], { form: { company: "Acme" } }, [], record(ROLE, "form")],
  ])("%s is stale", (_name, mapped, data, published, held) => {
    expect(isStale(mapped, data, published, held)).toBe(true);
  });

  // Each is missing from the published records for another reason than its answer being gone.
  test.each([
    ["a question that is not mapped", ["text"], {}, [], record("multi__a", "multi")],
    ["a question the survey no longer has", ["gone"], {}, [], record("gone")],
    // `PATCH { language }` alone: the stored row labels no longer match the survey's in that language.
    [
      "a matrix whose row labels do not match the response's language",
      ["matrix"],
      { matrix: { Speed: "Good" } },
      [],
      record("matrix__speed", "matrix"),
    ],
    [
      "a matrix with an unmatched row, although two sources publish the matched one",
      ["matrix"],
      { matrix: { Speed: "Good", Preis: "Bad" } },
      [record("matrix__speed", "matrix"), record("matrix__speed", "matrix")],
      record("matrix__price", "matrix"),
    ],
    [
      "a ranking with an item the survey no longer has",
      ["ranking"],
      { ranking: ["A", "Removed"] },
      [record("ranking__a", "ranking")],
      record("ranking__removed", "ranking"),
    ],
    ["a form field that is not mapped", [COMPANY, "form"], {}, [], record(ROLE, "form")],
  ])("the record of %s is kept", (_name, mapped, data, published, held) => {
    expect(isStale(mapped, data, published, held)).toBe(false);
  });

  test("a mapping of another survey does not count", () => {
    expect(createStaleRecordCheck(survey, {}, [mapping("text", "survey-2")], [])(record("text"))).toBe(false);
  });
});
