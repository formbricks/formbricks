import "./__mocks__/evaluator-setup";
import { describe, expect, test, vi } from "vitest";
import type { TResponseData } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type {
  TSurveyElement,
  TSurveyFormFieldsElement,
  TSurveyMatrixElement,
  TSurveyOpenTextElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import {
  getFirstErrorMessage,
  getFormFieldErrorMessages,
  getUnchangedFieldErrors,
  validateBlockResponses,
  validateElementResponse,
} from "./evaluator";

describe("validateElementResponse", () => {
  describe("matrix element validation rules", () => {
    test("should apply validation rules when matrix is required", () => {
      const element: TSurveyElement = {
        id: "matrix1",
        type: TSurveyElementTypeEnum.Matrix,
        headline: { default: "Matrix question" },
        required: true,
        shuffleOption: "none",
        rows: [
          { id: "row1", label: { default: "Row 1" } },
          { id: "row2", label: { default: "Row 2" } },
        ],
        columns: [
          { id: "col1", label: { default: "Col 1" } },
          { id: "col2", label: { default: "Col 2" } },
        ],
        validation: {
          rules: [{ id: "rule1", type: "minRowsAnswered", params: { min: 2 } }],
        },
      } as unknown as TSurveyMatrixElement;

      // Required check passes (at least 1 row), but validation rule fails (needs 2 rows)
      const result = validateElementResponse(element, { row1: "col1" }, "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    });

    test("should apply validation rules when matrix is not required", () => {
      const element: TSurveyElement = {
        id: "matrix1",
        type: TSurveyElementTypeEnum.Matrix,
        headline: { default: "Matrix question" },
        required: false,
        shuffleOption: "none",
        rows: [
          { id: "row1", label: { default: "Row 1" } },
          { id: "row2", label: { default: "Row 2" } },
          { id: "row3", label: { default: "Row 3" } },
        ],
        columns: [
          { id: "col1", label: { default: "Col 1" } },
          { id: "col2", label: { default: "Col 2" } },
        ],
        validation: {
          rules: [{ id: "rule1", type: "minRowsAnswered", params: { min: 2 } }],
        },
      } as unknown as TSurveyMatrixElement;

      const result = validateElementResponse(element, { row1: "col1" }, "en");
      expect(result.valid).toBe(false);
    });

    test("should apply answerAllRows validation rule", () => {
      const element: TSurveyElement = {
        id: "matrix1",
        type: TSurveyElementTypeEnum.Matrix,
        headline: { default: "Matrix question" },
        required: false,
        shuffleOption: "none",
        rows: [
          { id: "row1", label: { default: "Row 1" } },
          { id: "row2", label: { default: "Row 2" } },
        ],
        columns: [
          { id: "col1", label: { default: "Col 1" } },
          { id: "col2", label: { default: "Col 2" } },
        ],
        validation: {
          rules: [{ id: "rule1", type: "answerAllRows", params: {} }],
        },
      } as unknown as TSurveyMatrixElement;

      // Only 1 row answered, should fail
      const result1 = validateElementResponse(element, { row1: "col1" }, "en");
      expect(result1.valid).toBe(false);

      // All rows answered, should pass
      const result2 = validateElementResponse(element, { row1: "col1", row2: "col2" }, "en");
      expect(result2.valid).toBe(true);
    });
  });

  // ENG-7332: the server validates against the survey as stored, the survey against the element it
  // shows. Answers name rows and choices by label, as the survey stores them.
  describe("rules read the element as the respondent was offered it", () => {
    const tripMatrix = (extraRow: Record<string, unknown>) =>
      ({
        id: "trip",
        type: TSurveyElementTypeEnum.Matrix,
        headline: { default: "How was each part of your trip?" },
        required: true,
        shuffleOption: "none",
        rows: [
          { id: "flights", label: { default: "Flights" } },
          { id: "hotel", label: { default: "Hotel" } },
          { id: "visa", label: { default: "Visa Package" }, ...extraRow },
        ],
        columns: [
          { id: "okay", label: { default: "Okay" } },
          { id: "great", label: { default: "Great" } },
        ],
        validation: { rules: [{ id: "all", type: "answerAllRows", params: {} }] },
      }) as unknown as TSurveyMatrixElement;

    const premiumOnly = {
      id: "g",
      connector: "and",
      conditions: [
        {
          id: "c",
          leftOperand: { type: "element", value: "package" },
          operator: "equals",
          rightOperand: { type: "static", value: "premium" },
        },
      ],
    };

    const everyShownRow = { Flights: "Great", Hotel: "Okay" };

    test("answerAllRows passes when every row but the Hidden one is answered", () => {
      const result = validateElementResponse(tripMatrix({ hidden: true }), everyShownRow, "en");
      expect(result).toEqual({ valid: true, errors: [] });
    });

    test("answerAllRows still fails when a shown row is unanswered", () => {
      const result = validateElementResponse(tripMatrix({ hidden: true }), { Flights: "Great" }, "en");
      expect(result.errors.map((error) => error.ruleType)).toEqual(["answerAllRows"]);
    });

    test("answerAllRows passes when an older survey also answered the Hidden row", () => {
      const answers = { ...everyShownRow, "Visa Package": "Okay" };
      expect(validateElementResponse(tripMatrix({ hidden: true }), answers, "en").valid).toBe(true);
    });

    test("answerAllRows skips the rows the not-shown record lists, and only those", () => {
      const element = tripMatrix({ showIf: premiumOnly });
      const notShown = { rows: { trip: ["visa"] } };

      expect(validateElementResponse(element, everyShownRow, "en", { notShown }).valid).toBe(true);
      // The record names another element's rows, or none: the row was shown and must be answered.
      expect(
        validateElementResponse(element, everyShownRow, "en", { notShown: { rows: { other: ["visa"] } } })
          .valid
      ).toBe(false);
      expect(validateElementResponse(element, everyShownRow, "en").valid).toBe(false);
    });

    test("rankAll passes when every choice but the Hidden one is ranked", () => {
      const element = {
        id: "priorities",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank what matters most" },
        required: true,
        shuffleOption: "none",
        choices: [
          { id: "price", label: { default: "Price" } },
          { id: "comfort", label: { default: "Comfort" } },
          { id: "visa", label: { default: "Visa Package" }, hidden: true },
        ],
        validation: { rules: [{ id: "all", type: "rankAll", params: {} }] },
      } as unknown as TSurveyRankingElement;

      expect(validateElementResponse(element, ["Price", "Comfort"], "en").valid).toBe(true);
      expect(validateElementResponse(element, ["Price"], "en").valid).toBe(false);
    });

    test("Minimum ranked 1 with Maximum ranked 3 accepts 1 to 3 ranked and refuses 0 or 4 (ENG-7428)", () => {
      const element = {
        id: "brands",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank up to three brands" },
        required: true,
        shuffleOption: "none",
        choices: ["A", "B", "C", "D", "E"].map((label) => ({
          id: label.toLowerCase(),
          label: { default: label },
        })),
        validation: {
          logic: "and",
          rules: [
            { id: "min", type: "minRanked", params: { min: 1 } },
            { id: "max", type: "maxRanked", params: { max: 3 } },
          ],
        },
      } as unknown as TSurveyRankingElement;

      for (const answer of [["A"], ["A", "B"], ["A", "B", "C"]]) {
        expect(validateElementResponse(element, answer, "en").valid).toBe(true);
      }
      expect(validateElementResponse(element, [], "en").errors.map((error) => error.ruleId)).toEqual([
        "required",
      ]);
      expect(
        validateElementResponse(element, ["A", "B", "C", "D"], "en").errors.map((error) => error.ruleType)
      ).toEqual(["maxRanked"]);
    });

    test('Maximum ranked holds under "any is true" logic too, while the other rules stay alternatives', () => {
      const element = {
        id: "brands",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank up to three brands" },
        required: true,
        shuffleOption: "none",
        choices: ["A", "B", "C", "D", "E"].map((label) => ({
          id: label.toLowerCase(),
          label: { default: label },
        })),
        validation: {
          logic: "or",
          rules: [
            { id: "min", type: "minRanked", params: { min: 2 } },
            { id: "max", type: "maxRanked", params: { max: 3 } },
          ],
        },
      } as unknown as TSurveyRankingElement;

      expect(
        validateElementResponse(element, ["A", "B", "C", "D"], "en").errors.map((error) => error.ruleType)
      ).toEqual(["maxRanked"]);
      expect(validateElementResponse(element, ["A", "B", "C"], "en").valid).toBe(true);
      // Minimum ranked is still one alternative among the rest: alone, it fails, and nothing else passes.
      expect(validateElementResponse(element, ["A"], "en").errors.map((error) => error.ruleType)).toEqual([
        "minRanked",
      ]);
    });

    test("answers naming a Hidden row or choice by id are left out too, as API callers may send them", () => {
      const matrixAnswer = { flights: "great", hotel: "okay", visa: "okay" };
      expect(validateElementResponse(tripMatrix({ hidden: true }), matrixAnswer, "en").valid).toBe(true);

      const ranking = {
        id: "priorities",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank what matters most" },
        required: true,
        shuffleOption: "none",
        choices: [
          { id: "price", label: { default: "Price" } },
          { id: "comfort", label: { default: "Comfort" } },
          { id: "visa", label: { default: "Visa Package" }, hidden: true },
        ],
        validation: { rules: [{ id: "all", type: "rankAll", params: {} }] },
      } as unknown as TSurveyRankingElement;
      expect(validateElementResponse(ranking, ["price", "comfort", "visa"], "en").valid).toBe(true);
    });

    test("a required ranking or matrix answered only with what it does not offer reads as unanswered", () => {
      const ranking = {
        id: "priorities",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank what matters most" },
        required: true,
        shuffleOption: "none",
        choices: [
          { id: "price", label: { default: "Price" } },
          { id: "comfort", label: { default: "Comfort" } },
          { id: "visa", label: { default: "Visa Package" }, hidden: true },
        ],
        validation: { rules: [{ id: "all", type: "rankAll", params: {} }] },
      } as unknown as TSurveyRankingElement;

      for (const answer of [["visa"], ["Visa Package"]]) {
        const result = validateElementResponse(ranking, answer, "en");
        expect(result.errors.map((error) => error.ruleId)).toEqual(["required"]);
      }
      const hiddenOnly: Record<string, string>[] = [
        { "Visa Package": "Okay" },
        { Flights: "", "Visa Package": "Okay" },
      ];
      for (const answer of hiddenOnly) {
        const matrixResult = validateElementResponse(tripMatrix({ hidden: true }), answer, "en");
        expect(matrixResult.errors.map((error) => error.ruleId)).toContain("required");
      }
      // One shown row rated is an answer; "Answer all rows" is the rule that asks for the rest.
      const oneShownRow = validateElementResponse(
        tripMatrix({ hidden: true }),
        { Flights: "Great", "Visa Package": "Okay" },
        "en"
      );
      expect(oneShownRow.errors.map((error) => error.ruleId)).toEqual(["all"]);

      // Not required: an answer with nothing offered in it is no answer, which is allowed.
      const optional = { ...ranking, required: false } as TSurveyRankingElement;
      expect(validateElementResponse(optional, ["visa"], "en").valid).toBe(true);
    });

    test("selection rules count only the options offered, as the survey does", () => {
      const element = {
        id: "extras",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Which extras did you use?" },
        required: false,
        shuffleOption: "none",
        choices: [
          { id: "lounge", label: { default: "Lounge" } },
          { id: "spa", label: { default: "Spa" } },
          { id: "visa", label: { default: "Visa Package" }, hidden: true },
        ],
        validation: { rules: [{ id: "min", type: "minSelections", params: { min: 2 } }] },
      } as unknown as TSurveyElement;

      expect(validateElementResponse(element, ["Lounge", "Visa Package"], "en").valid).toBe(false);
      expect(validateElementResponse(element, ["Lounge", "Spa"], "en").valid).toBe(true);
    });

    test("an answer naming a Hidden choice stays a known choice", () => {
      // A respondent who picked "Visa Package" before it was hidden keeps a valid answer.
      const element = {
        id: "package",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Which package did you book?" },
        required: true,
        shuffleOption: "none",
        choices: [
          { id: "standard", label: { default: "Standard" } },
          { id: "visa", label: { default: "Visa Package" }, hidden: true },
        ],
      } as unknown as TSurveyElement;

      expect(validateElementResponse(element, "Visa Package", "en")).toEqual({ valid: true, errors: [] });
      // An API caller may name it by id, which the choice check accepts too.
      expect(validateElementResponse(element, "visa", "en")).toEqual({ valid: true, errors: [] });
    });
  });

  describe("unknown validation rule type", () => {
    test("should handle unknown rule type gracefully", () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
        validation: {
          rules: [{ id: "rule1", type: "unknown" as any, params: {} }],
        },
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "test", "en");
      expect(result.valid).toBe(true);
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });
});

describe("validateBlockResponses", () => {
  test("should return empty error map when all elements are valid", () => {
    const elements: TSurveyElement[] = [
      {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question 1" },
        required: false,
        inputType: "text",
        charLimit: 0,
      } as TSurveyOpenTextElement,
      {
        id: "text2",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question 2" },
        required: false,
        inputType: "text",
        charLimit: 0,
      } as TSurveyOpenTextElement,
    ];

    const responses: TResponseData = {
      text1: "value1",
      text2: "value2",
    };

    const result = validateBlockResponses(elements, responses, "en");
    expect(Object.keys(result)).toHaveLength(0);
  });

  test("should return error map with invalid elements", () => {
    const elements: TSurveyElement[] = [
      {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question 1" },
        required: true,
        inputType: "text",
        charLimit: 0,
      } as TSurveyOpenTextElement,
      {
        id: "text2",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question 2" },
        required: false,
        inputType: "text",
        charLimit: 0,
      } as TSurveyOpenTextElement,
    ];

    const responses: TResponseData = {
      text1: "",
      text2: "value2",
    };

    const result = validateBlockResponses(elements, responses, "en");
    expect(Object.keys(result)).toHaveLength(1);
    const text1Errors = result.text1;
    expect(text1Errors).toBeDefined();
    expect(text1Errors?.length).toBeGreaterThan(0);
  });

  test("should handle missing responses", () => {
    const elements: TSurveyElement[] = [
      {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: true,
        inputType: "text",
        charLimit: 0,
      } as TSurveyOpenTextElement,
    ];

    const responses: TResponseData = {};

    const result = validateBlockResponses(elements, responses, "en");
    expect(Object.keys(result)).toHaveLength(1);
    expect(result.text1).toBeDefined();
  });
});

describe("getFirstErrorMessage", () => {
  test("should return first error message for element", () => {
    const errorMap = {
      text1: [
        { ruleId: "rule1", ruleType: "minLength" as const, message: "First error" },
        { ruleId: "rule2", ruleType: "maxLength" as const, message: "Second error" },
      ],
    };

    const message = getFirstErrorMessage(errorMap, "text1");
    expect(message).toBe("First error");
  });

  test("should return undefined when element has no errors", () => {
    const errorMap = {
      text1: [{ ruleId: "rule1", ruleType: "minLength" as const, message: "Error" }],
    };

    const message = getFirstErrorMessage(errorMap, "text2");
    expect(message).toBeUndefined();
  });

  test("should return undefined when error map is empty", () => {
    const errorMap = {};
    const message = getFirstErrorMessage(errorMap, "text1");
    expect(message).toBeUndefined();
  });
});

describe("form fields validation", () => {
  const form = (
    fields: Partial<TSurveyFormFieldsElement["fields"][number]>[],
    required = false
  ): TSurveyFormFieldsElement => ({
    id: "form",
    type: TSurveyElementTypeEnum.FormFields,
    headline: { default: "Form" },
    required,
    fields: fields.map((field, index) => ({
      id: `f${String(index + 1)}`,
      label: { default: "Label" },
      required: false,
      inputType: "text",
      ...field,
    })),
  });
  const minLength = (id: string, min: number) => ({ id, type: "minLength" as const, params: { min } });
  const contains = (id: string, value: string) => ({ id, type: "contains" as const, params: { value } });
  const failedFields = (element: TSurveyFormFieldsElement, answer: Record<string, string> | undefined) =>
    validateElementResponse(element, answer as Record<string, string>, "en").errors.map(
      ({ fieldId, ruleId }) => [fieldId, ruleId]
    );

  test("a required field must be filled, whatever the others hold", () => {
    const element = form([{ required: true }, {}], true);

    expect(failedFields(element, undefined)).toEqual([["f1", "required"]]);
    expect(failedFields(element, { f2: "x" })).toEqual([["f1", "required"]]);
    expect(failedFields(element, { f1: "x" })).toEqual([]);
  });

  test("a form a rule made required needs every field when none is required by itself", () => {
    expect(failedFields(form([{}, {}], true), { f1: "x" })).toEqual([["f2", "required"]]);
  });

  test("the input type is checked per field, and an empty optional field passes", () => {
    const element = form([{ inputType: "email" }, { inputType: "url" }, { inputType: "phone" }]);

    expect(failedFields(element, {})).toEqual([]);
    expect(failedFields(element, { f1: "nope", f2: "https://formbricks.com", f3: "abc" })).toEqual([
      ["f1", "__implicit_email__"],
      ["f3", "__implicit_phone__"],
    ]);
  });

  test("each field combines its own rules with its own switch, and every field must pass", () => {
    const element = form([
      { validation: { logic: "or", rules: [minLength("long", 5), contains("dot", ".")] } },
      { validation: { logic: "and", rules: [minLength("long2", 5), contains("dot2", ".")] } },
    ]);

    expect(failedFields(element, { f1: "a.b", f2: "abcde." })).toEqual([]);
    // The first field passing its "any" does not carry the second one.
    expect(failedFields(element, { f1: "a.b", f2: "a.b" })).toEqual([["f2", "long2"]]);
  });

  test.each([
    ["email", "not-an-email"],
    ["url", "not a url"],
    ["phone", "invalid-phone"],
  ] as const)("a passing rule under any does not excuse a wrong %s", (inputType, answer) => {
    const element = form([{ inputType, validation: { logic: "or", rules: [minLength("long", 5)] } }]);
    expect(failedFields(element, { f1: answer })).toEqual([["f1", `__implicit_${inputType}__`]]);
  });

  test("a number field refuses text, required or not, and stays valid when empty", () => {
    const element = form([{ inputType: "number" }]);
    expect(failedFields(element, { f1: "abc" })).toEqual([["f1", "__implicit_number__"]]);
    expect(failedFields(element, { f1: "0x10" })).toEqual([["f1", "__implicit_number__"]]);
    expect(failedFields(element, { f1: "-12.5" })).toEqual([]);
    expect(failedFields(element, { f1: "1e3" })).toEqual([]);
    expect(failedFields(element, {})).toEqual([]);
  });

  test("under any, a right input type does not excuse failing every rule", () => {
    const element = form([
      { inputType: "email", validation: { logic: "or", rules: [minLength("long", 50)] } },
    ]);
    expect(failedFields(element, { f1: "a@example.com" })).toEqual([["f1", "long"]]);
  });

  test("messages are listed by field, and changing one answer keeps the other fields' errors", () => {
    const element = form([{ required: true }, { required: true }], true);
    const errors = validateBlockResponses([element], {}, "en");

    expect(Object.keys(getFormFieldErrorMessages(errors, "form"))).toEqual(["f1", "f2"]);
    expect(getUnchangedFieldErrors(errors.form, {}, { f1: "x" }).map(({ fieldId }) => fieldId)).toEqual([
      "f2",
    ]);
  });
});
