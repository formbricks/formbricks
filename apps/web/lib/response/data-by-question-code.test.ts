import { describe, expect, test } from "vitest";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { buildDataByQuestionCode, getQuestionCodes } from "./data-by-question-code";

describe("getQuestionCodes", () => {
  test("maps the Question ID of each coded question to its code and skips the uncoded ones", () => {
    const blocks = [
      {
        id: "b1",
        elements: [
          { id: "el1", type: "nps", code: "nps" },
          { id: "el2", type: "openText" },
        ],
      },
      {
        id: "b2",
        elements: [
          { id: "el3", type: "cta" },
          { id: "el4", type: "rating", code: "csat" },
        ],
      },
    ] as unknown as TSurveyBlock[];
    expect(getQuestionCodes(blocks)).toEqual({ el1: "nps", el4: "csat" });
  });

  test("lists a form field by field, under the field codes and not the form's own", () => {
    const blocks = [
      {
        id: "b1",
        elements: [
          { id: "form", type: "formFields", code: "q5", fields: [{ id: "f1", code: "q5_1" }, { id: "f2" }] },
        ],
      },
    ] as unknown as TSurveyBlock[];
    expect(getQuestionCodes(blocks)).toEqual({ "form.f1": "q5_1" });
  });
});

describe("buildDataByQuestionCode", () => {
  test("lists every coded question, null when nothing is stored, and leaves other keys out", () => {
    const byCode = buildDataByQuestionCode({ el1: 9, hidden: "x" }, { el1: "nps", el2: "why" });
    expect({ ...byCode }).toEqual({ nps: 9, why: null });
  });

  test("reads each form field out of the form's answer, null for an empty one", () => {
    const byCode = buildDataByQuestionCode(
      { form: { f1: "Acme" } },
      { "form.f1": "q5_1", "form.f2": "q5_2", "gone.f1": "q6_1" }
    );
    expect({ ...byCode }).toEqual({ q5_1: "Acme", q5_2: null, q6_1: null });
  });

  test("a code like `constructor` is an ordinary key", () => {
    const byCode = buildDataByQuestionCode({ el1: "a" }, { el1: "constructor" });
    expect(Object.getPrototypeOf(byCode)).toBeNull();
    expect(byCode.constructor).toBe("a");
  });
});
