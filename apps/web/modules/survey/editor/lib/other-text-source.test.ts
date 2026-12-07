import { describe, expect, test } from "vitest";
import type { TSurveyMultipleChoiceElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  NO_OTHER_TEXT_SOURCE,
  getOtherTextFromUpdateOnChoiceDelete,
  getOtherTextSourcePicker,
  otherTextFromPickerValue,
} from "./other-text-source";

/**
 * Piped "Other" text (ENG-7427), the editor's picker: C1 asks which brands the respondent knows, with
 * "Other – please specify"; C2's "Other" can show the text typed there.
 */

const option = (id: string) => ({ id, label: { default: id } });

const question = (id: string, choices: string[], extra: Record<string, unknown> = {}) =>
  ({
    id,
    type: "multipleChoiceSingle",
    headline: { default: id },
    required: false,
    choices: choices.map(option),
    ...extra,
  }) as unknown as TSurveyMultipleChoiceElement;

const survey = (...elements: TSurveyMultipleChoiceElement[]) =>
  ({
    blocks: elements.map((element) => ({ id: `b-${element.id}`, elements: [element] })),
  }) as unknown as TSurvey;

describe("getOtherTextSourcePicker", () => {
  const c1 = question("c1", ["acme", "other"]);

  test("lists the earlier questions with an Other option, and selects none by default", () => {
    const c2 = question("c2", ["acme", "other"]);
    const picker = getOtherTextSourcePicker(survey(c1, question("noOther", ["a", "b"]), c2), c2);
    expect(picker?.value).toBe(NO_OTHER_TEXT_SOURCE);
    expect(picker?.sources.map((source) => source.id)).toEqual(["c1"]);
    expect(picker?.unavailableSourceId).toBeUndefined();
  });

  test("selects the stored source", () => {
    const c2 = question("c2", ["acme", "other"], { otherTextFrom: "c1" });
    expect(getOtherTextSourcePicker(survey(c1, c2), c2)).toMatchObject({ value: "c1" });
  });

  test("keeps a stored source that no longer qualifies selectable, as unavailable", () => {
    const gone = question("c2", ["acme", "other"], { otherTextFrom: "deleted" });
    expect(getOtherTextSourcePicker(survey(c1, gone), gone)).toMatchObject({
      value: "deleted",
      unavailableSourceId: "deleted",
    });

    // Still shown when no question qualifies any more, so the author can reset it.
    const alone = question("c2", ["acme", "other"], { otherTextFrom: "c1" });
    expect(getOtherTextSourcePicker(survey(alone), alone)).toMatchObject({ unavailableSourceId: "c1" });
  });

  test("is hidden without an Other option, or with nothing to pick and nothing stored", () => {
    const noOther = question("c2", ["acme", "globex"], { otherTextFrom: "c1" });
    expect(getOtherTextSourcePicker(survey(c1, noOther), noOther)).toBeNull();

    const first = question("c2", ["acme", "other"]);
    expect(getOtherTextSourcePicker(survey(first, c1), first)).toBeNull();
  });
});

describe("otherTextFromPickerValue", () => {
  test("stores the picked source, and clears it for no source", () => {
    expect(otherTextFromPickerValue("c1")).toBe("c1");
    expect(otherTextFromPickerValue(NO_OTHER_TEXT_SOURCE)).toBeUndefined();
  });
});

describe("getOtherTextFromUpdateOnChoiceDelete", () => {
  test("deleting Other clears the question's source; deleting another option leaves it", () => {
    const afterOther = getOtherTextFromUpdateOnChoiceDelete("other");
    expect(afterOther).toHaveProperty("otherTextFrom", undefined);
    expect({ otherTextFrom: "c1", ...afterOther }.otherTextFrom).toBeUndefined();

    expect(getOtherTextFromUpdateOnChoiceDelete("acme")).toEqual({});
  });
});
