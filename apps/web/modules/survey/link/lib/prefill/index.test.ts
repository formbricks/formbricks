import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { FORBIDDEN_IDS } from "@formbricks/types/surveys/validation";
import { getFirstOpeningParams, getLinkAnswers, getPrefillValue } from "./index";

describe("prefill integration tests", () => {
  const mockSurvey = {
    id: "survey1",
    name: "Test Survey",
    createdAt: new Date(),
    updatedAt: new Date(),
    blocks: [
      {
        id: "block1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Open Text Question" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q2",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Multiple Choice Question" },
            required: false,
            choices: [
              { id: "c1", label: { default: "Option 1" } },
              { id: "c2", label: { default: "Option 2" } },
            ],
            shuffleOption: "none",
          },
          {
            id: "q3",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Multiple Choice with Other" },
            required: false,
            choices: [
              { id: "c3", label: { default: "Option 3" } },
              { id: "other", label: { default: "Other" } },
            ],
            shuffleOption: "none",
          },
          {
            id: "q4",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Multiple Choice Multi" },
            required: false,
            choices: [
              { id: "c4", label: { default: "Option 4" } },
              { id: "c5", label: { default: "Option 5" } },
            ],
            shuffleOption: "none",
          },
          {
            id: "q5",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Multiple Choice Multi with Other" },
            required: false,
            choices: [
              { id: "c6", label: { default: "Option 6" } },
              { id: "other", label: { default: "Other" } },
            ],
            shuffleOption: "none",
          },
          {
            id: "q6",
            type: TSurveyElementTypeEnum.NPS,
            headline: { default: "NPS Question" },
            required: false,
            lowerLabel: { default: "Not likely" },
            upperLabel: { default: "Very likely" },
          },

          {
            id: "q8",
            type: TSurveyElementTypeEnum.Consent,
            headline: { default: "Consent Question" },
            required: true,
            label: { default: "I agree" },
          },
          {
            id: "q9",
            type: TSurveyElementTypeEnum.Rating,
            headline: { default: "Rating Question" },
            required: false,
            range: 5,
            scale: "number",
            lowerLabel: { default: "Not good" },
            upperLabel: { default: "Very good" },
          },
          {
            id: "q10",
            type: TSurveyElementTypeEnum.PictureSelection,
            headline: { default: "Picture Selection" },
            required: false,
            choices: [
              { id: "p1", imageUrl: "image1.jpg" },
              { id: "p2", imageUrl: "image2.jpg" },
            ],
            allowMulti: false,
          },
          {
            id: "q11",
            type: TSurveyElementTypeEnum.PictureSelection,
            headline: { default: "Multi Picture Selection" },
            required: false,
            choices: [
              { id: "p3", imageUrl: "image3.jpg" },
              { id: "p4", imageUrl: "image4.jpg" },
            ],
            allowMulti: true,
          },
        ],
      },
    ],
    welcomeCard: {
      enabled: true,
      headline: { default: "Welcome" },
      subheader: { default: "" },
      buttonLabel: { default: "Start" },
    },
    hiddenFields: {},
    languages: {
      default: "default",
    },
    status: "draft",
  } as unknown as TSurvey;

  test("returns undefined when no valid questions are matched", () => {
    const searchParams = new URLSearchParams();
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("ignores forbidden IDs", () => {
    const searchParams = new URLSearchParams();
    FORBIDDEN_IDS.forEach((id) => {
      searchParams.set(id, "value");
    });
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("correctly handles OpenText questions", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q1", "Open text answer");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q1: "Open text answer" });
  });

  test("validates MultipleChoiceSingle questions with label", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q2", "Option 1");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q2: "Option 1" });
  });

  test("validates MultipleChoiceSingle questions with option ID", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q2", "c2");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    // Option ID is converted to label
    expect(result).toEqual({ q2: "Option 2" });
  });

  test("invalidates MultipleChoiceSingle with non-existent option", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q2", "Non-existent option");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("handles MultipleChoiceSingle with Other option", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q3", "Custom answer");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q3: "Custom answer" });
  });

  test("handles MultipleChoiceMulti questions with labels", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q4", "Option 4,Option 5");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q4: ["Option 4", "Option 5"] });
  });

  test("handles MultipleChoiceMulti questions with option IDs", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q4", "c4,c5");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    // Option IDs are converted to labels
    expect(result).toEqual({ q4: ["Option 4", "Option 5"] });
  });

  test("handles MultipleChoiceMulti with mixed IDs and labels", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q4", "c4,Option 5");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    // Mixed: ID converted to label + label stays as-is
    expect(result).toEqual({ q4: ["Option 4", "Option 5"] });
  });

  test("handles MultipleChoiceMulti with Other", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q5", "Option 6,Custom answer");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q5: ["Option 6", "Custom answer"] });
  });

  test("validates NPS questions", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q6", "7");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q6: 7 });
  });

  test("invalidates NPS with out-of-range values", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q6", "11");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("validates Consent questions", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q8", "accepted");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q8: "accepted" });
  });

  test("invalidates required Consent questions with dismissed value", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q8", "dismissed");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("validates Rating questions within range", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q9", "3");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q9: 3 });
  });

  test("invalidates Rating questions out of range", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q9", "6");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("handles single PictureSelection", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q10", "1");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q10: ["p1"] });
  });

  test("handles multi PictureSelection", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q11", "1,2");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q11: ["p3", "p4"] });
  });

  test("handles multiple valid questions", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q1", "Open text answer");
    searchParams.set("q2", "Option 2");
    searchParams.set("q6", "9");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({
      q1: "Open text answer",
      q2: "Option 2",
      q6: 9,
    });
  });

  test("handles questions with invalid JSON in NPS/Rating", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q6", "{invalid&json}");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("handles empty required fields", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q1", "");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toBeUndefined();
  });

  test("handles whitespace in comma-separated values", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q4", "Option 4 ,  Option 5");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q4: ["Option 4", "Option 5"] });
  });

  test("ignores trailing commas in multi-select", () => {
    const searchParams = new URLSearchParams();
    searchParams.set("q4", "Option 4,Option 5,");
    const result = getPrefillValue(mockSurvey, searchParams, "default");
    expect(result).toEqual({ q4: ["Option 4", "Option 5"] });
  });
});

describe("prefill by question code", () => {
  const openText = (id: string, code?: string) => ({
    id,
    ...(code ? { code } : {}),
    type: TSurveyElementTypeEnum.OpenText,
    headline: { default: id },
    required: false,
    inputType: "text" as const,
    charLimit: { enabled: false },
  });
  const survey = {
    id: "survey1",
    blocks: [
      {
        id: "block1",
        elements: [
          openText("rnd9k2x", "age"),
          openText("plain"),
          openText("clash", "other_code"),
          openText("legacy", "clash"),
          openText("langq", "lang"),
        ],
      },
    ],
  } as unknown as TSurvey;

  test("fills the question that carries the code", () => {
    expect(getPrefillValue(survey, new URLSearchParams("age=34"), "default")).toEqual({ rnd9k2x: "34" });
  });

  test("still fills by Question ID", () => {
    expect(getPrefillValue(survey, new URLSearchParams("rnd9k2x=34"), "default")).toEqual({ rnd9k2x: "34" });
  });

  test("the ID wins when it equals another question's code", () => {
    expect(getPrefillValue(survey, new URLSearchParams("clash=x"), "default")).toEqual({ clash: "x" });
  });

  test("the ID param wins over the code param of the same question, in either order", () => {
    expect(getPrefillValue(survey, new URLSearchParams("age=1&rnd9k2x=2"), "default")).toEqual({
      rnd9k2x: "2",
    });
    expect(getPrefillValue(survey, new URLSearchParams("rnd9k2x=2&age=1"), "default")).toEqual({
      rnd9k2x: "2",
    });
  });

  test("ignores unknown names and a question without a code is not reachable as 'undefined'", () => {
    expect(getPrefillValue(survey, new URLSearchParams("nope=1&undefined=2"), "default")).toBeUndefined();
  });

  test("a code never captures a link system param", () => {
    expect(getPrefillValue(survey, new URLSearchParams("lang=de"), "default")).toBeUndefined();
  });
});

describe("prefill by answer code", () => {
  const choice = (id: string, label: string, code?: string) => ({ id, label: { default: label }, code });
  const survey = {
    id: "survey1",
    name: "Codes",
    createdAt: new Date(),
    updatedAt: new Date(),
    blocks: [
      {
        id: "block1",
        elements: [
          {
            id: "q1id",
            code: "hello",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Single" },
            required: false,
            shuffleOption: "none",
            choices: [choice("o1", "Red", "1"), choice("o2", "Blue", "2")],
          },
          {
            id: "q2id",
            code: "many",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Multi" },
            required: false,
            shuffleOption: "none",
            choices: [choice("m1", "Red", "1"), choice("m2", "Blue", "2"), choice("m3", "Green", "3")],
          },
          {
            id: "q3id",
            code: "swap",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Collision" },
            required: false,
            shuffleOption: "none",
            choices: [choice("s1", "1", "2"), choice("s2", "2", "1")],
          },
          {
            id: "q4id",
            code: "withother",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Other" },
            required: false,
            shuffleOption: "none",
            choices: [choice("t1", "Cat", "1"), choice("other", "Other", "98")],
          },
          {
            id: "q5id",
            code: "nocodes",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "No codes" },
            required: false,
            shuffleOption: "none",
            choices: [choice("n1", "Yes"), choice("n2", "No")],
          },
        ],
      },
    ],
  } as unknown as TSurvey;

  const prefill = (query: string) => getPrefillValue(survey, new URLSearchParams(query), "default");

  test("?hello=2 selects the second option by its answer code", () => {
    expect(prefill("hello=2")).toEqual({ q1id: "Blue" });
    expect(prefill("hello=1")).toEqual({ q1id: "Red" });
  });

  test("option ID and label links behave as before", () => {
    expect(prefill("hello=o2")).toEqual({ q1id: "Blue" });
    expect(prefill("hello=Blue")).toEqual({ q1id: "Blue" });
    expect(prefill("q1id=o2")).toEqual({ q1id: "Blue" });
    expect(prefill("q1id=2")).toEqual({ q1id: "Blue" }); // a code also works under the Question ID
  });

  test("a label that looks like another option's code wins", () => {
    expect(prefill("swap=1")).toEqual({ q3id: "1" });
    expect(prefill("swap=2")).toEqual({ q3id: "2" });
  });

  test("multi select takes comma-separated codes, in order, mixed with labels", () => {
    expect(prefill("many=1,2")).toEqual({ q2id: ["Red", "Blue"] });
    expect(prefill("many=3,1")).toEqual({ q2id: ["Green", "Red"] });
    expect(prefill("many=3,Red")).toEqual({ q2id: ["Green", "Red"] });
  });

  test("with an Other option a code selects the option, other text stays free text", () => {
    expect(prefill("withother=1")).toEqual({ q4id: "Cat" });
    expect(prefill("withother=98")).toEqual({ q4id: "Other" });
    expect(prefill("withother=dog")).toEqual({ q4id: "dog" });
  });

  test("an unknown code is ignored", () => {
    expect(prefill("hello=3")).toBeUndefined();
    expect(prefill("many=1,9")).toBeUndefined();
  });

  test("a question whose options have no codes ignores code-looking values", () => {
    expect(prefill("nocodes=1")).toBeUndefined();
    expect(prefill("nocodes=undefined")).toBeUndefined();
    expect(prefill("nocodes=Yes")).toEqual({ q5id: "Yes" });
  });

  // What tells a new click in an email embed from a reload of the same link (ADR 0124).
  test("getFirstOpeningParams names a link's answers and where it starts, not its other parameters", () => {
    const params = new URLSearchParams("hello=2&swap=1&utm_source=mail&lang=de&startAt=swap");
    expect(getFirstOpeningParams(survey, params)).toEqual(["hello", "swap", "skipPrefilled", "startAt"]);
  });

  describe("getLinkAnswers", () => {
    const linkAnswers = (query: string) => getLinkAnswers(survey, new URLSearchParams(query));

    test("holds only the parameters that answer a question, in any order", () => {
      const answers = linkAnswers("skipPrefilled=true&hello=2&swap=1&utm_source=mail&lang=de");
      expect(answers).toBe("hello=2&swap=1");
      expect(linkAnswers("swap=1&source=x&hello=2&skipPrefilled=true")).toBe(answers);
      expect(linkAnswers("hello=1&swap=1")).not.toBe(answers);
    });

    test("a link that names no question, or gives it no value, brings none", () => {
      expect(linkAnswers("hello=&unknown=1&skipPrefilled=true")).toBeUndefined();
    });

    test("keeps a value no option has: one renamed since, or a label in another language", () => {
      expect(prefill("hello=Ja")).toBeUndefined();
      expect(linkAnswers("hello=Ja&swap=1")).toBe("hello=Ja&swap=1");
    });

    test("stays within what the server takes", () => {
      expect(linkAnswers(`withother=${"x".repeat(5000)}`)).toHaveLength(4096);
    });
  });
});
