import { baseMockSurvey, mockGetRandomValues, setNextRandomNormalizedValue } from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test } from "vitest";
import type { TJsWorkspaceStateSurvey } from "../../../types/js";
import { type TAllowedFileExtension, ZAllowedFileExtension, mimeTypes } from "../../../types/storage";
import type { TSurveyLanguage } from "../../../types/surveys/types";
import {
  getDefaultLanguageCode,
  getMimeType,
  getShuffledRowIndices,
  getSurveyLanguageTag,
  isFileTypeAllowed,
  resolveSelectedLanguageCode,
  mimeTypes as uploadMimeTypes,
} from "./utils";

describe("getMimeType", () => {
  Object.entries(mimeTypes).forEach(([extension, expectedMimeType]) => {
    test(`should return "${expectedMimeType}" for extension "${extension}"`, () => {
      expect(getMimeType(extension as TAllowedFileExtension)).toBe(expectedMimeType);
    });
  });
});

describe("isFileTypeAllowed", () => {
  test("takes a file whose extension the question allows, in any case", () => {
    expect(isFileTypeAllowed("photo.png", ["png", "pdf"])).toBe(true);
    expect(isFileTypeAllowed("Report.PDF", ["png", "pdf"])).toBe(true);
  });

  test("refuses a file whose extension the question does not allow", () => {
    expect(isFileTypeAllowed("report.pdf", ["png"])).toBe(false);
  });

  test("without a restriction, takes every extension the storage API allows, in any case", () => {
    for (const extension of ZAllowedFileExtension.options) {
      expect(isFileTypeAllowed(`file.${extension}`)).toBe(true);
      expect(isFileTypeAllowed(`file.${extension.toUpperCase()}`, [])).toBe(true);
    }
  });

  test.each(["report.bin", "setup.exe", "photo.png.bin"])(
    "without a restriction, refuses %s, which the storage API refuses",
    (fileName) => {
      expect(isFileTypeAllowed(fileName)).toBe(false);
    }
  );

  test.each(["README", "png", "file."])(
    "refuses %s, which has no extension, as the storage API does",
    (fileName) => {
      expect(isFileTypeAllowed(fileName)).toBe(false);
      expect(isFileTypeAllowed(fileName, ["png"])).toBe(false);
    }
  );

  test("checks against exactly the storage API's allowlist", () => {
    expect(Object.keys(uploadMimeTypes).sort()).toEqual([...ZAllowedFileExtension.options].sort());
  });
});

describe("getDefaultLanguageCode", () => {
  const mockSurveyLanguageEn: TSurveyLanguage = {
    default: true,
    enabled: true,
    language: {
      id: "lang1",
      code: "en",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
  };
  const mockSurveyLanguageEs: TSurveyLanguage = {
    default: false,
    enabled: true,
    language: {
      id: "lang2",
      code: "es",
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
  };

  test("should return the code of the default language", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      languages: [mockSurveyLanguageEs, mockSurveyLanguageEn],
    };
    expect(getDefaultLanguageCode(survey)).toBe("en");
  });

  test("should return undefined if no default language", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      languages: [{ ...mockSurveyLanguageEs, default: false }], // Ensure 'default' is explicitly false
    };
    expect(getDefaultLanguageCode(survey)).toBeUndefined();
  });

  test("should return undefined if languages array is empty", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      languages: [],
    };
    expect(getDefaultLanguageCode(survey)).toBeUndefined();
  });
});

describe("resolveSelectedLanguageCode", () => {
  test("returns the sentinel when the pick is the default language", () => {
    // Selecting the default must record the same thing as never touching the switcher, because
    // survey.tsx resolves "default" to the default language's stored code for response.language.
    expect(resolveSelectedLanguageCode("en-US", "en-US")).toBe("default");
  });

  test("returns the picked code for a non-default language", () => {
    expect(resolveSelectedLanguageCode("de-DE", "en-US")).toBe("de-DE");
  });

  test("returns the sentinel when a canonical pick matches a legacy default code", () => {
    // The dedupe keeps the canonical row, so the visible default option reads "hi-IN" on a survey
    // whose default row stores "hi". Comparing raw strings would store "hi-IN" instead of the
    // sentinel, and response.language would then differ from the untouched-switcher path.
    expect(resolveSelectedLanguageCode("hi-IN", "hi")).toBe("default");
  });

  test("returns the sentinel when a legacy pick matches a canonical default code", () => {
    expect(resolveSelectedLanguageCode("hi", "hi-IN")).toBe("default");
  });

  test("does not collapse two different languages that share nothing canonical", () => {
    expect(resolveSelectedLanguageCode("hi-IN", "en-US")).toBe("hi-IN");
  });

  test("passes the code through untouched when the survey has no default language", () => {
    expect(resolveSelectedLanguageCode("de-DE", undefined)).toBe("de-DE");
  });
});

describe("getSurveyLanguageTag", () => {
  const languageWithCode = (code: string, isDefault: boolean): TSurveyLanguage => ({
    default: isDefault,
    enabled: true,
    language: {
      id: `lang-${code}`,
      code,
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "proj1",
    },
  });

  const surveyWithLanguages = (languages: TSurveyLanguage[]): TJsWorkspaceStateSurvey => ({
    ...baseMockSurvey,
    languages,
  });

  const multiLanguageSurvey = surveyWithLanguages([
    languageWithCode("en-US", true),
    languageWithCode("de-DE", false),
  ]);

  test("returns a configured language code unchanged", () => {
    expect(getSurveyLanguageTag(multiLanguageSurvey, "de-DE")).toBe("de-DE");
  });

  test('resolves the "default" sentinel to the default language code', () => {
    // "default" is the renderer's internal marker, not a language tag: putting it in a lang
    // attribute would declare a language that does not exist.
    expect(getSurveyLanguageTag(multiLanguageSurvey, "default")).toBe("en-US");
  });

  test("resolves an empty language code to the default language code", () => {
    expect(getSurveyLanguageTag(multiLanguageSurvey, "")).toBe("en-US");
  });

  test("returns null when the survey has no languages configured", () => {
    // A single-language survey declares nothing, so the host document's language stands.
    expect(getSurveyLanguageTag(surveyWithLanguages([]), "default")).toBeNull();
  });

  test("returns null when no language is marked default", () => {
    expect(
      getSurveyLanguageTag(surveyWithLanguages([languageWithCode("de-DE", false)]), "default")
    ).toBeNull();
  });

  test("falls back to the default for a code the survey does not have", () => {
    // The tag lands in a DOM lang attribute, so an unconfigured code would declare a language whose
    // content is not being rendered — getLocalizedValue falls back to the default text, and a screen
    // reader would read that text with the wrong pronunciation rules. The offline restore path can
    // replay a persisted language that has since been removed from the survey.
    expect(getSurveyLanguageTag(multiLanguageSurvey, "fr-FR")).toBe("en-US");
  });

  test("falls back to the default for a configured but disabled language", () => {
    // Same rule the server applies to ?lang=: a language that is not offered is not declared.
    const survey = surveyWithLanguages([
      languageWithCode("en-US", true),
      { ...languageWithCode("de-DE", false), enabled: false },
    ]);
    expect(getSurveyLanguageTag(survey, "de-DE")).toBe("en-US");
  });

  test("resolves a legacy alias to the stored canonical code", () => {
    // The stored code is what content is keyed under, so that is what the tag has to be.
    const survey = surveyWithLanguages([languageWithCode("en-US", true), languageWithCode("hi-IN", false)]);
    expect(getSurveyLanguageTag(survey, "hi")).toBe("hi-IN");
  });

  test("returns null when nothing matches and there is no default either", () => {
    const survey = surveyWithLanguages([languageWithCode("de-DE", false)]);
    expect(getSurveyLanguageTag(survey, "fr-FR")).toBeNull();
  });
});

describe("getShuffledRowIndices", () => {
  beforeEach(() => {
    mockGetRandomValues.mockReset();
  });

  test('should return unshuffled for "none"', () => {
    expect(getShuffledRowIndices(5, "none")).toEqual([0, 1, 2, 3, 4]);
  });

  test('should shuffle all for "all"', () => {
    setNextRandomNormalizedValue(0.1);
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledRowIndices(3, "all")).toEqual([1, 2, 0]);
  });

  test('should shuffle except last for "exceptLast"', () => {
    setNextRandomNormalizedValue(0.1);
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledRowIndices(4, "exceptLast")).toEqual([1, 2, 0, 3]);
  });

  test("should handle n=0 or n=1", () => {
    expect(getShuffledRowIndices(0, "all")).toEqual([]);
    expect(getShuffledRowIndices(1, "all")).toEqual([0]);
    expect(getShuffledRowIndices(1, "exceptLast")).toEqual([0]);
  });

  test('should reverse all for "reverseOrderOccasionally" when random < 0.5', () => {
    // getSecureRandom returns < 0.5, so the array is reversed
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledRowIndices(4, "reverseOrderOccasionally")).toEqual([3, 2, 1, 0]);
  });

  test('should keep original order for "reverseOrderOccasionally" when random >= 0.5', () => {
    // getSecureRandom returns >= 0.5, so the array is NOT reversed
    setNextRandomNormalizedValue(0.7);
    expect(getShuffledRowIndices(4, "reverseOrderOccasionally")).toEqual([0, 1, 2, 3]);
  });

  test('should preserve all elements with "reverseOrderOccasionally"', () => {
    setNextRandomNormalizedValue(0.3);
    const result = getShuffledRowIndices(5, "reverseOrderOccasionally");
    expect(result).toHaveLength(5);
    expect(result.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  test('should reverse all except last for "reverseOrderExceptLast" when random < 0.5', () => {
    // getSecureRandom returns < 0.5, so the array (minus last) is reversed
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledRowIndices(4, "reverseOrderExceptLast")).toEqual([2, 1, 0, 3]);
  });

  test('should keep original order for "reverseOrderExceptLast" when random >= 0.5', () => {
    // getSecureRandom returns >= 0.5, so the array is NOT reversed
    setNextRandomNormalizedValue(0.7);
    expect(getShuffledRowIndices(4, "reverseOrderExceptLast")).toEqual([0, 1, 2, 3]);
  });

  test('should always keep last element in place for "reverseOrderExceptLast"', () => {
    setNextRandomNormalizedValue(0.3);
    const result = getShuffledRowIndices(5, "reverseOrderExceptLast");
    expect(result[result.length - 1]).toBe(4);
    expect(result).toHaveLength(5);
    expect(result.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  test('should handle n=1 for "reverseOrderOccasionally" and "reverseOrderExceptLast"', () => {
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledRowIndices(1, "reverseOrderOccasionally")).toEqual([0]);
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledRowIndices(1, "reverseOrderExceptLast")).toEqual([0]);
  });
});
