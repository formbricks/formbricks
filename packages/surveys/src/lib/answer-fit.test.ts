import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TFitElement, answerFitsElement, getFittingAnswers } from "./answer-fit";

const label = (en: string, de?: string) => ({ default: en, ...(de ? { de } : {}) });

const choices = [
  { id: "c1", label: label("Red", "Rot") },
  { id: "c2", label: label("Blue", "Blau") },
];
const withOther = [...choices, { id: "other", label: label("Other") }];

const single = (over: Partial<TFitElement> = {}): TFitElement => ({
  id: "q",
  type: TSurveyElementTypeEnum.MultipleChoiceSingle,
  choices,
  ...over,
});
const multi = (over: Partial<TFitElement> = {}): TFitElement => ({
  id: "q",
  type: TSurveyElementTypeEnum.MultipleChoiceMulti,
  choices,
  ...over,
});

const matrix: TFitElement = {
  id: "q",
  type: TSurveyElementTypeEnum.Matrix,
  rows: [{ id: "r1", label: label("Speed", "Tempo") }],
  columns: [{ id: "k1", label: label("Good", "Gut") }],
};

describe("answerFitsElement", () => {
  test.each([undefined, null])("treats a missing answer (%s) as not given", (value) => {
    expect(
      answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.OpenText }, value as never, "default")
    ).toBe(false);
  });

  test.each([
    ["text", "hello", true],
    ["a number", 42, true],
    ["blank text", "   ", false],
    ["a list", ["hello"], false],
  ])("an open text answer fits when it is %s: %s", (_, value, fits) => {
    expect(answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.OpenText }, value, "default")).toBe(
      fits
    );
  });

  describe("single select", () => {
    test("fits an option named by its label in the response's language", () => {
      expect(answerFitsElement(single(), "Rot", "de")).toBe(true);
    });

    test("fits an option named by its label in another of the survey's languages", () => {
      expect(answerFitsElement(single(), "Blue", "de")).toBe(true);
    });

    test("does not fit an option that was removed since", () => {
      expect(answerFitsElement(single(), "Green", "default")).toBe(false);
    });

    test("fits free text when the question has Other", () => {
      expect(answerFitsElement(single({ choices: withOther }), "Green", "default")).toBe(true);
    });

    test("does not fit an empty answer even when the question has Other", () => {
      expect(answerFitsElement(single({ choices: withOther }), "", "default")).toBe(false);
    });

    test("does not fit the Other option's own label without Other on the question", () => {
      expect(answerFitsElement(single(), "Other", "default")).toBe(false);
    });
  });

  describe("multi select", () => {
    test("fits options named by their labels", () => {
      expect(answerFitsElement(multi(), ["Red", "Blue"], "default")).toBe(true);
    });

    test("fits one free text when the question has Other", () => {
      expect(answerFitsElement(multi({ choices: withOther }), ["Red", "Green"], "default")).toBe(true);
    });

    test("does not fit two free texts, even with Other", () => {
      expect(answerFitsElement(multi({ choices: withOther }), ["Green", "Pink"], "default")).toBe(false);
    });

    test("does not fit free text without Other", () => {
      expect(answerFitsElement(multi(), ["Red", "Green"], "default")).toBe(false);
    });

    test.each([[[]], ["Red"], [["Red", 3]]])("does not fit %j, which is not a list of labels", (value) => {
      expect(answerFitsElement(multi(), value as never, "default")).toBe(false);
    });
  });

  describe("ranking", () => {
    const ranking: TFitElement = { id: "q", type: TSurveyElementTypeEnum.Ranking, choices };

    test("fits when every ranked item is still an option", () => {
      expect(answerFitsElement(ranking, ["Blue", "Red"], "default")).toBe(true);
    });

    test("does not fit when a ranked item was removed", () => {
      expect(answerFitsElement(ranking, ["Blue", "Green"], "default")).toBe(false);
    });
  });

  describe("picture selection", () => {
    const pictures = (allowMulti?: boolean): TFitElement => ({
      id: "q",
      type: TSurveyElementTypeEnum.PictureSelection,
      allowMulti,
      choices: [{ id: "p1" }, { id: "p2" }],
    });

    test("fits one picture named by its ID", () => {
      expect(answerFitsElement(pictures(), ["p1"], "default")).toBe(true);
    });

    test("fits several pictures only when the question allows several", () => {
      expect(answerFitsElement(pictures(true), ["p1", "p2"], "default")).toBe(true);
      expect(answerFitsElement(pictures(false), ["p1", "p2"], "default")).toBe(false);
    });

    test("does not fit a picture that was removed", () => {
      expect(answerFitsElement(pictures(), ["p9"], "default")).toBe(false);
    });

    test("does not fit a question that has lost all its pictures", () => {
      expect(
        answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.PictureSelection }, ["p1"], "default")
      ).toBe(false);
    });
  });

  describe("matrix", () => {
    test("fits when every row and column is still on the question", () => {
      expect(answerFitsElement(matrix, { Tempo: "Gut" }, "de")).toBe(true);
    });

    test.each([
      ["a removed row", { Price: "Good" }],
      ["a removed column", { Speed: "Bad" }],
      ["no rows answered", {}],
      ["a list", ["Speed"]],
      ["text", "Speed"],
    ])("does not fit %s", (_, value) => {
      expect(answerFitsElement(matrix, value as never, "default")).toBe(false);
    });

    test("does not fit a question that has lost its rows and columns", () => {
      expect(
        answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.Matrix }, { Speed: "Good" }, "default")
      ).toBe(false);
    });
  });

  test.each([
    [0, true],
    [10, true],
    [11, false],
    [-1, false],
    [5.5, false],
    ["5", false],
  ])("an NPS answer of %j fits: %s", (value, fits) => {
    expect(answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.NPS }, value, "default")).toBe(fits);
  });

  test.each([TSurveyElementTypeEnum.Rating, TSurveyElementTypeEnum.CSAT, TSurveyElementTypeEnum.CES])(
    "a %s answer fits from 1 up to the question's range",
    (type) => {
      const element = { id: "q", type, range: 7 };
      expect(answerFitsElement(element, 7, "default")).toBe(true);
      expect(answerFitsElement(element, 8, "default")).toBe(false);
      expect(answerFitsElement(element, 0, "default")).toBe(false);
    }
  );

  test("a rating without a range fits up to 5", () => {
    expect(answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.Rating }, 5, "default")).toBe(true);
    expect(answerFitsElement({ id: "q", type: TSurveyElementTypeEnum.Rating }, 6, "default")).toBe(false);
  });

  test.each([
    [TSurveyElementTypeEnum.Consent, "accepted", true],
    [TSurveyElementTypeEnum.Consent, "dismissed", false],
    [TSurveyElementTypeEnum.CTA, "clicked", true],
    [TSurveyElementTypeEnum.CTA, "accepted", false],
  ])("a %s answer of %s fits: %s", (type, value, fits) => {
    expect(answerFitsElement({ id: "q", type }, value, "default")).toBe(fits);
  });

  test.each([
    TSurveyElementTypeEnum.FileUpload,
    TSurveyElementTypeEnum.Address,
    TSurveyElementTypeEnum.ContactInfo,
  ])("a %s answer fits as a list of text", (type) => {
    expect(answerFitsElement({ id: "q", type }, ["a", "b"], "default")).toBe(true);
    expect(answerFitsElement({ id: "q", type }, "a", "default")).toBe(false);
  });

  test.each([TSurveyElementTypeEnum.Date, TSurveyElementTypeEnum.Cal, TSurveyElementTypeEnum.Signature])(
    "a %s answer fits as non-empty text",
    (type) => {
      expect(answerFitsElement({ id: "q", type }, "2026-12-04", "default")).toBe(true);
      expect(answerFitsElement({ id: "q", type }, " ", "default")).toBe(false);
    }
  );

  test("an answer to a question type it doesn't know never fits", () => {
    // A type the enum does not have, as a survey from a newer version could hold.
    const unknownType = "hologram" as unknown as TSurveyElementTypeEnum;
    expect(answerFitsElement({ id: "q", type: unknownType }, "anything", "default")).toBe(false);
  });
});

describe("getFittingAnswers", () => {
  test("keeps only the answers to the given questions that still fit them", () => {
    const elements: TFitElement[] = [
      { id: "name", type: TSurveyElementTypeEnum.OpenText },
      { ...single(), id: "color" },
      { id: "score", type: TSurveyElementTypeEnum.NPS },
    ];

    const fitting = getFittingAnswers(
      elements,
      { name: "Pat", color: "Green", score: 9, unrelated: "kept out" },
      "default"
    );

    expect(fitting).toEqual({ name: "Pat", score: 9 });
  });
});
