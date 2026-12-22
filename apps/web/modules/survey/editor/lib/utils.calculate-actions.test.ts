import {
  condition,
  field,
  groupLabels,
  groupNamed,
  operatorValues,
  survey,
  t,
} from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSingleCondition } from "@formbricks/types/surveys/logic";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  getActionOperatorOptions,
  getActionValueOptions,
  getActionVariableOptions,
  getConditionOperatorOptions,
  getConditionValueOptions,
  getMatchValueProps,
  isComputedBooleanField,
  isComputedDateField,
} from "./utils";

describe("calculate action options", () => {
  const typed = survey([
    field({ storageKey: "plan", name: "Plan" }),
    field({ storageKey: "score", name: "Score", source: "computed", dataType: "number", key: "score_key" }),
    field({ storageKey: "note", name: "Note", source: "computed", dataType: "string" }),
  ]);

  test("only computed fields can be assigned to, and a shared one shows its library key", () => {
    // There is nothing to assign to an ingested field: its value arrives from outside the survey.
    expect(getActionVariableOptions(typed)).toEqual([
      expect.objectContaining({
        value: "score",
        label: "Score",
        meta: { variableType: "number", hint: "score_key" },
      }),
      expect.objectContaining({ value: "note", label: "Note", meta: { variableType: "text" } }),
    ]);
  });

  test("only a computed date field gets the date Set value row", () => {
    // P38: a date field's Set value is stored as an expression, its one-step row included.
    const withDate = survey([
      field({ storageKey: "signup", name: "Signup", dataType: "date" }),
      field({ storageKey: "checked", name: "Checked", source: "computed", dataType: "date" }),
      field({ storageKey: "score", name: "Score", source: "computed", dataType: "number" }),
    ]);

    expect(isComputedDateField(withDate, "checked")).toBe(true);
    expect(isComputedDateField(withDate, "score")).toBe(false);
    expect(isComputedDateField(withDate, "signup")).toBe(false);
    expect(isComputedDateField(withDate, "")).toBe(false);
  });

  test("a date field is set to a day, a date question's answer or another date field, one step only assigning", () => {
    const lastBlockIdx = surveyFlowFixture.blocks.length - 1;
    const groups = getActionValueOptions(
      SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt,
      surveyFlowFixture,
      lastBlockIdx,
      t
    );

    expect(groupNamed(groups, "common.questions")?.options.map((option) => option.value)).toEqual([
      "last_purchase",
    ]);
    expect(groupNamed(groups, "common.embedded_data")?.options.map((option) => option.value)).toEqual([
      SURVEY_FLOW_FIXTURE_IDS.hiddenFields.signupDate,
    ]);
    expect(getActionOperatorOptions(t, "date").map((option) => option.value)).toEqual(["assign"]);
  });

  test("a Set value step with no field yet offers Assign, which every field type takes", () => {
    expect(getActionOperatorOptions(t).map((option) => option.value)).toEqual(["assign"]);
  });

  test("the value picker draws the same Embedded Data group, with no auto-captured one", () => {
    // `evaluateLogic` computes these assignments from `responseData` and variables alone, so a
    // reserved value offered here would read as unset every time.
    const groups = getActionValueOptions("note", typed, 0, t);

    expect(groupLabels(groups)).toEqual(["common.questions", "common.embedded_data"]);
    expect(groupNamed(groups, "common.embedded_data")?.options.map((option) => option.value)).toEqual([
      "plan",
    ]);
  });

  test("assigning to a number field only offers values that can be numbers", () => {
    const groups = getActionValueOptions("score", typed, 0, t);

    expect(groupNamed(groups, "common.questions")?.options.map((option) => option.value)).toEqual([
      "q_number",
    ]);
    // The legacy string field stays comparable; the text variable does not.
    expect(groupNamed(groups, "common.embedded_data")?.options.map((option) => option.value)).toEqual([
      "plan",
    ]);
  });
});

describe("a calculated true/false field (ENG-6973)", () => {
  const withBoolean = survey([
    field({ storageKey: "qualified", name: "Qualified", source: "computed", dataType: "boolean" }),
    field({ storageKey: "source_flag", name: "Source flag", source: "computed", dataType: "boolean" }),
    field({ storageKey: "is_pro", name: "Is pro", dataType: "boolean" }),
    field({ storageKey: "plan", name: "Plan" }),
    field({ storageKey: "note", name: "Note", source: "computed", dataType: "string" }),
  ]);

  test("its Set value row only assigns", () => {
    expect(isComputedBooleanField(withBoolean, "qualified")).toBe(true);
    expect(isComputedBooleanField(withBoolean, "is_pro")).toBe(false);
    expect(isComputedBooleanField(withBoolean, "note")).toBe(false);
    expect(getActionOperatorOptions(t, "boolean").map((option) => option.value)).toEqual(["assign"]);
  });

  test("its Set value takes True, False or another true/false field, and no question", () => {
    const groups = getActionValueOptions("qualified", withBoolean, 0, t);

    expect(groupLabels(groups)).toEqual(["common.choices", "common.embedded_data"]);
    expect(groupNamed(groups, "common.choices")?.options).toEqual([
      { label: "common.true", value: "static:true", meta: { type: "static" } },
      { label: "common.false", value: "static:false", meta: { type: "static" } },
    ]);
    // Calculated and passed-in true/false fields, never itself, and no text field.
    expect(groupNamed(groups, "common.embedded_data")?.options.map((option) => option.value)).toEqual([
      "source_flag",
      "is_pro",
    ]);
  });

  test("a condition on it compares by True / False, with no free text", () => {
    const variableCondition = condition({ type: "variable", value: "qualified" });

    expect(
      operatorValues(getConditionOperatorOptions(variableCondition, withBoolean, t)).toSorted((a, b) =>
        String(a).localeCompare(String(b))
      )
    ).toEqual(
      ["equals", "doesNotEqual", "isSet", "isNotSet"].toSorted((a: string, b: string) => a.localeCompare(b))
    );
    const props = getMatchValueProps(variableCondition, withBoolean, t);
    expect(props.showInput).toBe(false);
    expect(groupNamed(props.options, "common.choices")?.options.map((option) => option.value)).toEqual([
      "true",
      "false",
    ]);
    expect(groupNamed(props.options, "common.embedded_data")?.options.map((option) => option.value)).toEqual(
      expect.arrayContaining(["source_flag", "is_pro"])
    );
  });

  test("it is offered as a condition's left operand", () => {
    const groups = getConditionValueOptions(withBoolean, t, 0);

    expect(groupNamed(groups, "common.embedded_data")?.options.map((option) => option.value)).toContain(
      "qualified"
    );
  });
});

describe("dataType coverage", () => {
  test("every Embedded Data type produces a usable right-hand side", () => {
    // A missing arm shows as a condition the author can select and then never complete, which is
    // invisible until someone builds one — so this walks the schema's own list rather than a copy.
    const dataTypes: TEmbeddedDataType[] = ["string", "number", "boolean", "date"];

    const expectedInput: Record<TEmbeddedDataType, string | undefined> = {
      string: "text",
      number: "number",
      date: "date",
      // The one type with no free-text box at all: its two spellings are offered as choices.
      boolean: undefined,
    };

    for (const dataType of dataTypes) {
      const localSurvey = survey([field({ storageKey: "f", dataType })]);
      const props = getMatchValueProps(condition({ type: "hiddenField", value: "f" }), localSurvey, t);

      expect(props.show).toBe(true);
      expect(props.showInput).toBe(dataType !== "boolean");
      expect(props.inputType).toBe(expectedInput[dataType]);
    }
  });
});

/**
 * The right-hand side when the operand is a survey **element**, which `getElementMatchValueProps`
 * answers with a six-way dispatch on the element's type.
 *
 * Its own fixture rather than the shared one: the scales and the choice list would change what the
 * questions group holds for every other test here. Before these cases the whole switch was
 * unreachable from a unit test — `getMatchValueProps` was only ever called with a `hiddenField` or
 * `reserved` operand — so four mutations inside it passed the entire suite.
 */
describe("getMatchValueProps for an element operand", () => {
  const withElements = (): TSurvey =>
    ({
      id: "survey1",
      endings: [],
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q_rating",
              type: TSurveyElementTypeEnum.Rating,
              headline: { default: "How was it?" },
              required: false,
              scale: "number",
              range: 5,
            },
            {
              id: "q_nps",
              type: TSurveyElementTypeEnum.NPS,
              headline: { default: "Would you recommend us?" },
              required: false,
            },
            {
              id: "q_choice",
              type: TSurveyElementTypeEnum.MultipleChoiceSingle,
              headline: { default: "Pick one" },
              required: false,
              choices: [
                { id: "c1", label: { default: "Alpha" } },
                { id: "c2", label: { default: "Beta" } },
              ],
              shuffleOption: "none",
            },
            {
              id: "q_retired",
              type: TSurveyElementTypeEnum.MultipleChoiceMulti,
              headline: { default: "Pick some" },
              required: false,
              choices: [
                { id: "r1", label: { default: "Alpha" } },
                { id: "r2", label: { default: "Beta" }, hidden: true },
              ],
              shuffleOption: "none",
            },
            {
              id: "q_pictures",
              type: TSurveyElementTypeEnum.PictureSelection,
              headline: { default: "Pick a picture" },
              required: false,
              allowMulti: false,
              choices: [
                { id: "p1", imageUrl: "https://example.com/1.png" },
                { id: "p2", imageUrl: "https://example.com/2.png", hidden: true },
              ],
            },
            {
              id: "q_grid",
              type: TSurveyElementTypeEnum.Matrix,
              headline: { default: "Rate each" },
              required: false,
              rows: [{ id: "row1", label: { default: "Speed" } }],
              columns: [
                { id: "col1", label: { default: "Good" } },
                { id: "col2", label: { default: "Bad" }, hidden: true },
              ],
              shuffleOption: "none",
            },
            {
              id: "q_when",
              type: TSurveyElementTypeEnum.Date,
              headline: { default: "When?" },
              required: false,
              format: "M-d-y",
            },
          ],
        },
      ],
      embeddedFields: [
        field({ storageKey: "plan", name: "Plan" }),
        field({ storageKey: "score", name: "Score", source: "computed", dataType: "number" }),
        field({ storageKey: "note", name: "Note", source: "computed", dataType: "string" }),
        field({ storageKey: "signed_up", name: "Signed up", dataType: "date" }),
      ],
    }) as unknown as TSurvey;

  const propsForElement = (elementId: string, operator: TSingleCondition["operator"] = "equals") =>
    getMatchValueProps(condition({ type: "element", value: elementId }, operator), withElements(), t);

  test("NPS offers its whole 0-10 scale, and a rating its declared range", () => {
    // Off by one at either end is a value the author cannot select and a respondent can answer with.
    expect(propsForElement("q_nps").options[0].options.map((option) => option.value)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(propsForElement("q_rating").options[0].options.map((option) => option.value)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  test("a numeric scale compares against computed fields only", () => {
    // The one branch that filters by source: an ingested field's value arrives as text from outside
    // the survey, and a scale answer is a number the respondent picked.
    const embedded = groupNamed(propsForElement("q_rating").options, "common.embedded_data");

    expect(embedded?.options.map((option) => option.value)).toEqual(["score"]);
  });

  test("a date question keeps every text field the old Date branch offered", () => {
    // The carve-out in `isEmbeddedFieldComparableAs`, and the half of that rule nothing pinned:
    // opposite a `date`, a **computed** string is offered too — today's Date branch does that, and
    // a text field's value is free text a respondent may well have typed a date into. Ingested
    // strings come along by the general rule; the computed `note` is here only because of the
    // `wanted === "date"` arm. `score` is a number and cannot be read as a day, so it is out.
    const embedded = groupNamed(propsForElement("q_when").options, "common.embedded_data");

    expect(embedded?.options.map((option) => option.value)).toEqual(["plan", "note", "signed_up"]);
  });

  test("a choice question offers its own choices as static values", () => {
    // `meta.type` is what `ConditionsEditor` copies onto the stored right operand, so a choice
    // labelled as a reference would be looked up as a field id and resolve to nothing.
    expect(groupNamed(propsForElement("q_choice").options, "common.choices")?.options).toEqual([
      { label: "Alpha", value: "c1", meta: { type: "static" } },
      { label: "Beta", value: "c2", meta: { type: "static" } },
    ]);
  });

  test("a Hidden choice stays in the list, marked Hidden, with its id, order and label (ENG-7035)", () => {
    // No respondent can pick a Hidden option, so a condition on it looks like any other but matches
    // nobody. It stays listed, not dropped: a condition saved before the option was hidden still has
    // to show its value. Only the badge tells it apart; `meta.type` is what gets stored.
    expect(groupNamed(propsForElement("q_retired").options, "common.choices")?.options).toEqual([
      { label: "Alpha", value: "r1", meta: { type: "static" } },
      { label: "Beta", value: "r2", meta: { type: "static", badge: "common.hidden" } },
    ]);
  });

  test("unhiding the choice drops the badge and leaves the option as it was", () => {
    const unhidden = withElements();
    const retired = unhidden.blocks[0].elements.find((element) => element.id === "q_retired");
    if (retired?.type !== TSurveyElementTypeEnum.MultipleChoiceMulti) throw new Error("fixture changed");
    retired.choices[1].hidden = false;

    const props = getMatchValueProps(condition({ type: "element", value: "q_retired" }), unhidden, t);
    expect(groupNamed(props.options, "common.choices")?.options).toEqual([
      { label: "Alpha", value: "r1", meta: { type: "static" } },
      { label: "Beta", value: "r2", meta: { type: "static" } },
    ]);
  });

  test("a Hidden picture choice and a Hidden matrix column are marked the same way", () => {
    // Hidden applies to every item a respondent picks from (ZOptionVisibility), so the other two
    // static value lists mark it too.
    const pictures = groupNamed(propsForElement("q_pictures").options, "common.choices")?.options;
    expect(pictures?.map((option) => [option.value, option.meta])).toEqual([
      ["p1", { type: "static" }],
      ["p2", { type: "static", badge: "common.hidden" }],
    ]);

    const columns = groupNamed(propsForElement("q_grid").options, "common.choices")?.options;
    expect(columns).toEqual([
      { label: "Good", value: "0", meta: { type: "static" } },
      { label: "Bad", value: "1", meta: { type: "static", badge: "common.hidden" } },
    ]);
  });
});
