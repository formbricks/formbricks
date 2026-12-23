import "./__mocks__/evaluator-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type {
  TSurveyElement,
  TSurveyMatrixElement,
  TSurveyOpenTextElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { validateElementResponse } from "./evaluator";

describe("validateElementResponse", () => {
  describe("required field validation", () => {
    test("should return error when required field is empty", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: true,
        inputType: "text",
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "", "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].ruleId).toBe("required");
    });

    test("should return valid when required field has value", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: true,
        inputType: "text",
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "test value", "en");
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    describe("Signature element", () => {
      const signatureElement = (required: boolean) =>
        ({
          id: "sig1",
          type: TSurveyElementTypeEnum.Signature,
          headline: { default: "Sign here" },
          required,
          allowTypedSignature: true,
        }) as unknown as TSurveyElement;
      const signatureUrl = "/storage/ws1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";

      test.each([
        ["an empty string", ""],
        ["undefined", undefined],
      ])("should block a required Signature left as %s with the required error", (_label, value) => {
        const result = validateElementResponse(signatureElement(true), value, "en");

        expect(result.valid).toBe(false);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].ruleId).toBe("required");
      });

      test("should accept a required Signature that holds a stored URL", () => {
        expect(validateElementResponse(signatureElement(true), signatureUrl, "en").valid).toBe(true);
      });

      test("should let an optional Signature be skipped", () => {
        expect(validateElementResponse(signatureElement(false), "", "en").valid).toBe(true);
        expect(validateElementResponse(signatureElement(false), undefined as never, "en").valid).toBe(true);
      });
    });

    test("should return valid when field is not required", () => {
      const element: TSurveyElement = {
        id: "text1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        charLimit: 0,
      } as unknown as TSurveyOpenTextElement;

      const result = validateElementResponse(element, "", "en");
      expect(result.valid).toBe(true);
    });

    test("should return error when required multi-select has other selected but no text", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, ["opt1", ""], "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("required");
    });

    test("should return error when optional multi-select has other selected but no text", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: false,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, ["Option 1", ""], "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("required");
    });

    test("should return error when optional single-select has other selected but no text", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: false,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, "", "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("required");
    });

    test("should return error when optional single-select has blank other text", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: false,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, "   ", "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("required");
    });

    test("should return valid when optional single-select has no response", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: false,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, undefined, "en");
      expect(result.valid).toBe(true);
    });

    test("should return valid when required multi-select has other with text (legacy sentinel)", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, ["opt1", "", "custom"], "en");
      expect(result.valid).toBe(true);
    });

    test("should return valid when required multi-select has other text without sentinel", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: true,
        // The Other option is what makes the trailing free-text value ("custom") legitimate;
        // legacy clients send it without the "" sentinel.
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, ["opt1", "custom"], "en");
      expect(result.valid).toBe(true);
    });

    test("should reject single-select value that is not a configured option (no Other option)", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "yes", label: { default: "Yes" } },
          { id: "no", label: { default: "No" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, "ARBITRARY_VALUE", "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("invalidOption");
    });

    test("should accept single-select value matching a configured option by id or label", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "yes", label: { default: "Yes" } },
          { id: "no", label: { default: "No" } },
        ],
      } as unknown as TSurveyElement;

      expect(validateElementResponse(element, "yes", "en").valid).toBe(true); // by id
      expect(validateElementResponse(element, "No", "en").valid).toBe(true); // by label
    });

    test("should reject multi-select values that are not configured options (no Other option)", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "opt2", label: { default: "Option 2" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, ["Option 1", "injected"], "en");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("invalidOption");
    });

    test("should accept a choice by its default label when the response language code's label is empty (ENG-2001)", () => {
      // Reproduces the broken-survey state: the default language is keyed by its real code
      // ("en-GB") but that key is empty, while the actual label text lives under "default".
      // The submitted value is the default label; membership must still resolve via the fallback.
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick", "en-GB": "" },
        required: true,
        choices: [
          { id: "c1", label: { default: "AdJUST", "en-GB": "" } },
          { id: "c2", label: { default: "Keep", "en-GB": "" } },
        ],
      } as unknown as TSurveyElement;

      // Response recorded under the default language's real code (see getDefaultLanguageCode).
      expect(validateElementResponse(element, "AdJUST", "en-GB").valid).toBe(true);
      expect(validateElementResponse(element, "c2", "en-GB").valid).toBe(true); // still matches by id
    });

    test("should still reject a genuinely invalid value when labels are empty for the language (ENG-2001)", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick", "en-GB": "" },
        required: true,
        choices: [
          { id: "c1", label: { default: "AdJUST", "en-GB": "" } },
          { id: "c2", label: { default: "Keep", "en-GB": "" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, "INJECTED", "en-GB");
      expect(result.valid).toBe(false);
      expect(result.errors[0].ruleId).toBe("invalidOption");
    });

    test("should accept the rendered default label when the default language's code key holds a stale value (ENG-4103)", () => {
      // The renderer shows `default` but reports the response language as the default's real code,
      // whose key here carries an older label respondents never see.
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Tier" },
        required: true,
        choices: [
          { id: "gold", label: { default: "Gold (200만원)", "ko-KR": "Gold | 2,000,000 KRW" } },
          { id: "silver", label: { default: "Silver (100만원)", "ko-KR": "Silver | 1,000,000 KRW" } },
        ],
      } as unknown as TSurveyElement;

      expect(validateElementResponse(element, "Gold (200만원)", "ko-KR").valid).toBe(true);
      expect(validateElementResponse(element, "Silver | 1,000,000 KRW", "ko-KR").valid).toBe(true);

      const injected = validateElementResponse(element, "Platinum", "ko-KR");
      expect(injected.valid).toBe(false);
      expect(injected.errors[0].ruleId).toBe("invalidOption");
    });

    test("should accept a multi-select label stored under another language than the response's (ENG-4103)", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1", de: "Option eins" } },
          { id: "opt2", label: { default: "Option 2", de: "Option zwei" } },
        ],
      } as unknown as TSurveyElement;

      expect(validateElementResponse(element, ["Option 1", "Option zwei"], "de").valid).toBe(true);
      expect(validateElementResponse(element, ["Option 1", "Option drei"], "de").valid).toBe(false);
    });

    test("should accept arbitrary free text for a single-select with an Other option", () => {
      const element = {
        id: "single1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "other", label: { default: "Other" } },
        ],
      } as unknown as TSurveyElement;

      const result = validateElementResponse(element, "some free text", "en");
      expect(result.valid).toBe(true);
    });

    test("should not throw for a malformed choice element missing choices", () => {
      const element = {
        id: "mc1",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Pick" },
        required: false,
      } as unknown as TSurveyElement; // choices intentionally absent

      expect(() => validateElementResponse(element, "anything", "en")).not.toThrow();
      expect(validateElementResponse(element, "anything", "en").valid).toBe(true);
    });

    test("should handle required ranking element - at least one ranked", () => {
      const element: TSurveyElement = {
        id: "rank1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "opt2", label: { default: "Option 2" } },
        ],
      } as unknown as TSurveyRankingElement;

      const result = validateElementResponse(element, ["opt1"], "en");
      expect(result.valid).toBe(true);
    });

    test("should return error when required ranking element has no ranked options", () => {
      const element: TSurveyElement = {
        id: "rank1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these" },
        required: true,
        choices: [
          { id: "opt1", label: { default: "Option 1" } },
          { id: "opt2", label: { default: "Option 2" } },
        ],
      } as unknown as TSurveyRankingElement;

      const result = validateElementResponse(element, [], "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    });

    test("should handle required matrix element - at least 1 row must be answered", () => {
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
      } as unknown as TSurveyMatrixElement;

      // At least 1 row answered should pass
      const result1 = validateElementResponse(element, { row1: "col1" }, "en");
      expect(result1.valid).toBe(true);

      // All rows answered should also pass
      const result2 = validateElementResponse(element, { row1: "col1", row2: "col2" }, "en");
      expect(result2.valid).toBe(true);
    });

    test("should return error when required matrix element has no rows answered", () => {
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
      } as unknown as TSurveyMatrixElement;

      const result = validateElementResponse(element, {}, "en");
      expect(result.valid).toBe(false);
      expect(result.errors).toHaveLength(1);
    });
  });
});
