import { describe, expect, test } from "vitest";
import type { TSurveyMultipleChoiceElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  getOtherTextFromUpdateOnChoiceDelete,
  getOtherTextRecall,
  opensOtherTextRecall,
} from "./other-text-source";

/**
 * Piped "Other" text (ENG-7427), the editor's `@` recall: C1 asks which brands the respondent knows, with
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

describe("getOtherTextRecall", () => {
  const c1 = question("c1", ["acme", "other"]);

  test("lists the earlier questions with an Other option, with no source by default", () => {
    const c2 = question("c2", ["acme", "other"]);
    const recall = getOtherTextRecall(survey(c1, question("noOther", ["a", "b"]), c2), c2);
    expect(recall?.sources.map((source) => source.id)).toEqual(["c1"]);
    expect(recall?.sourceId).toBeUndefined();
    expect(recall?.isUnavailable).toBe(false);
  });

  test("returns the stored source", () => {
    const c2 = question("c2", ["acme", "other"], { otherTextFrom: "c1" });
    expect(getOtherTextRecall(survey(c1, c2), c2)).toMatchObject({ sourceId: "c1", isUnavailable: false });
  });

  test("flags a stored source that no longer qualifies as unavailable", () => {
    const gone = question("c2", ["acme", "other"], { otherTextFrom: "deleted" });
    expect(getOtherTextRecall(survey(c1, gone), gone)).toMatchObject({
      sourceId: "deleted",
      isUnavailable: true,
    });

    // Still returned when no question qualifies any more, so the author can remove it.
    const alone = question("c2", ["acme", "other"], { otherTextFrom: "c1" });
    expect(getOtherTextRecall(survey(alone), alone)).toMatchObject({ sourceId: "c1", isUnavailable: true });
  });

  test("is null without an Other option, or with nothing to pick and nothing stored", () => {
    const noOther = question("c2", ["acme", "globex"], { otherTextFrom: "c1" });
    expect(getOtherTextRecall(survey(c1, noOther), noOther)).toBeNull();

    const first = question("c2", ["acme", "other"]);
    expect(getOtherTextRecall(survey(first, c1), first)).toBeNull();
  });
});

describe("opensOtherTextRecall", () => {
  const c1 = question("c1", ["acme", "other"]);
  const c2 = question("c2", ["acme", "other"]);

  test("opens on @ when an earlier question can fill Other", () => {
    expect(opensOtherTextRecall("@", getOtherTextRecall(survey(c1, c2), c2))).toBe(true);
  });

  test("leaves @ and other keys as typing when there is nothing to pick", () => {
    expect(opensOtherTextRecall("a", getOtherTextRecall(survey(c1, c2), c2))).toBe(false);
    expect(opensOtherTextRecall("@", null)).toBe(false);

    const stale = question("c2", ["acme", "other"], { otherTextFrom: "c1" });
    expect(opensOtherTextRecall("@", getOtherTextRecall(survey(stale), stale))).toBe(false);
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
