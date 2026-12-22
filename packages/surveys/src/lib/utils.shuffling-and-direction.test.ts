import { baseMockSurvey, mockGetRandomValues, setNextRandomNormalizedValue } from "./__mocks__/utils-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { PIPED_OTHER_OPTION_ID, withPipedOtherOption } from "@formbricks/types/surveys/other-text-piping";
import type { TJsWorkspaceStateSurvey } from "../../../types/js";
import {
  cn,
  findBlockByElementId,
  getElementsFromSurveyBlocks,
  getShuffledChoicesIds,
  isRTL,
  isRTLLanguage,
  mirrorPlacementForDir,
} from "./utils";

describe("getShuffledChoicesIds", () => {
  beforeEach(() => {
    mockGetRandomValues.mockReset();
  });

  const choicesBase = [
    { id: "c1", label: { en: "Choice 1" } },
    { id: "c2", label: { en: "Choice 2" } },
    { id: "c3", label: { en: "Choice 3" } },
  ];
  const choicesWithOther = [...choicesBase, { id: "other", label: { en: "Other" } }];

  test('should return unshuffled for "none"', () => {
    expect(getShuffledChoicesIds(choicesBase, "none")).toEqual(["c1", "c2", "c3"]);
    expect(getShuffledChoicesIds(choicesWithOther, "none")).toEqual(["c1", "c2", "c3", "other"]);
  });

  test('should shuffle all (no "other") for "all"', () => {
    setNextRandomNormalizedValue(0.1);
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledChoicesIds(choicesBase, "all")).toEqual(["c2", "c3", "c1"]);
  });

  test('should shuffle all (with "other") for "all", keeping "other" last', () => {
    setNextRandomNormalizedValue(0.1);
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledChoicesIds(choicesWithOther, "all")).toEqual(["c2", "c3", "c1", "other"]);
  });

  test('should shuffle except last (no "other") for "exceptLast"', () => {
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledChoicesIds(choicesBase, "exceptLast")).toEqual(["c2", "c1", "c3"]);
  });

  test('should shuffle except last (with "other") for "exceptLast", keeping "other" truly last', () => {
    setNextRandomNormalizedValue(0.1);
    expect(getShuffledChoicesIds(choicesWithOther, "exceptLast")).toEqual(["c2", "c1", "c3", "other"]);
  });

  test("keeps an Other that shows piped text last too (ENG-7427)", () => {
    const { choices } = withPipedOtherOption(
      { choices: [{ id: "other", label: { en: "Other" } }, ...choicesBase] },
      "XYZ brand"
    );
    for (let i = 0; i < 3; i++) setNextRandomNormalizedValue(0.1);
    expect(getShuffledChoicesIds(choices, "all").at(-1)).toBe(PIPED_OTHER_OPTION_ID);
  });

  test("leaves an authored choice whose id looks like the piped one where it is", () => {
    const authored = [
      { id: PIPED_OTHER_OPTION_ID, label: { en: "A" } },
      ...choicesBase,
      { id: "other", label: { en: "Other" } },
    ];
    expect(getShuffledChoicesIds(authored, "none")).toEqual([
      PIPED_OTHER_OPTION_ID,
      "c1",
      "c2",
      "c3",
      "other",
    ]);
  });

  test("should handle empty or single choice arrays", () => {
    expect(getShuffledChoicesIds([], "all")).toEqual([]);
    const singleChoice = [{ id: "s1", label: { en: "Single" } }];
    expect(getShuffledChoicesIds(singleChoice, "all")).toEqual(["s1"]);
    expect(getShuffledChoicesIds(singleChoice, "exceptLast")).toEqual(["s1"]);
  });

  test('should reverse all for "reverseOrderOccasionally" when random < 0.5', () => {
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledChoicesIds(choicesBase, "reverseOrderOccasionally")).toEqual(["c3", "c2", "c1"]);
  });

  test('should keep original order for "reverseOrderOccasionally" when random >= 0.5', () => {
    setNextRandomNormalizedValue(0.7);
    expect(getShuffledChoicesIds(choicesBase, "reverseOrderOccasionally")).toEqual(["c1", "c2", "c3"]);
  });

  test('should preserve "other" at end with "reverseOrderOccasionally" when reversed', () => {
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledChoicesIds(choicesWithOther, "reverseOrderOccasionally")).toEqual([
      "c3",
      "c2",
      "c1",
      "other",
    ]);
  });

  test('should preserve all elements with "reverseOrderOccasionally"', () => {
    setNextRandomNormalizedValue(0.3);
    const result = getShuffledChoicesIds(choicesBase, "reverseOrderOccasionally");
    expect(result).toHaveLength(3);
    expect([...result].sort()).toEqual(["c1", "c2", "c3"]);
  });

  test('should reverse all except last for "reverseOrderExceptLast" when random < 0.5', () => {
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledChoicesIds(choicesBase, "reverseOrderExceptLast")).toEqual(["c2", "c1", "c3"]);
  });

  test('should keep original order for "reverseOrderExceptLast" when random >= 0.5', () => {
    setNextRandomNormalizedValue(0.7);
    expect(getShuffledChoicesIds(choicesBase, "reverseOrderExceptLast")).toEqual(["c1", "c2", "c3"]);
  });

  test('should keep last regular choice in place with "reverseOrderExceptLast", "other" appended after', () => {
    setNextRandomNormalizedValue(0.3);
    expect(getShuffledChoicesIds(choicesWithOther, "reverseOrderExceptLast")).toEqual([
      "c2",
      "c1",
      "c3",
      "other",
    ]);
  });

  test('should always keep last regular element in place for "reverseOrderExceptLast"', () => {
    setNextRandomNormalizedValue(0.3);
    const result = getShuffledChoicesIds(choicesBase, "reverseOrderExceptLast");
    expect(result[result.length - 1]).toBe("c3");
    expect(result).toHaveLength(3);
    expect([...result].sort()).toEqual(["c1", "c2", "c3"]);
  });
});
describe("getQuestionsFromSurvey", () => {
  test("should return elements from blocks", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { en: "Question 1" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
            {
              id: "q2",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { en: "Question 2" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
        {
          id: "block2",
          name: "Block 2",
          elements: [
            {
              id: "q3",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { en: "Question 3" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
    };

    const questions = getElementsFromSurveyBlocks(survey.blocks);
    expect(questions).toHaveLength(3);
    expect(questions[0].id).toBe("q1");
    expect(questions[1].id).toBe("q2");
    expect(questions[2].id).toBe("q3");
  });

  test("should return empty array when blocks is empty", () => {
    const survey = {
      ...baseMockSurvey,
      blocks: [],
    } as TJsWorkspaceStateSurvey;

    expect(getElementsFromSurveyBlocks(survey.blocks)).toEqual([]);
  });

  test("should handle blocks with no elements", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      blocks: [
        { id: "block1", name: "Block 1", elements: [] },
        {
          id: "block2",
          name: "Block 2",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { en: "Q1" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
    };

    const questions = getElementsFromSurveyBlocks(survey.blocks);
    expect(questions).toHaveLength(1);
    expect(questions[0].id).toBe("q1");
  });
});

describe("findBlockByElementId", () => {
  const survey: TJsWorkspaceStateSurvey = {
    ...baseMockSurvey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { en: "Question 1" },
            required: false,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q2",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { en: "Question 2" },
            required: false,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ],
      },
      {
        id: "block2",
        name: "Block 2",
        elements: [
          {
            id: "q3",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { en: "Question 3" },
            required: false,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ],
      },
    ],
  };

  test("should find block containing the element", () => {
    const block = findBlockByElementId(survey.blocks, "q1");
    expect(block).toBeDefined();
    expect(block?.id).toBe("block1");

    const block2 = findBlockByElementId(survey.blocks, "q3");
    expect(block2).toBeDefined();
    expect(block2?.id).toBe("block2");
  });

  test("should return undefined for non-existent element", () => {
    const block = findBlockByElementId(survey.blocks, "nonexistent");
    expect(block).toBeUndefined();
  });

  test("should find the block by question code when no element has that ID", () => {
    const coded = {
      ...survey,
      blocks: survey.blocks.map((b) =>
        b.id === "block2" ? { ...b, elements: b.elements.map((e) => ({ ...e, code: "age" })) } : b
      ),
    };
    expect(findBlockByElementId(coded.blocks, "age")?.id).toBe("block2");
  });

  test("the Question ID wins when it equals another question's code", () => {
    const clash = {
      ...survey,
      blocks: survey.blocks.map((b) =>
        b.id === "block2" ? { ...b, elements: b.elements.map((e) => ({ ...e, code: "q1" })) } : b
      ),
    };
    expect(findBlockByElementId(clash.blocks, "q1")?.id).toBe("block1");
  });
});

describe("isRTL", () => {
  test("returns true for RTL text", () => {
    expect(isRTL("مرحبا")).toBe(true);
    expect(isRTL("שלום")).toBe(true);
  });

  test("returns false for LTR text", () => {
    expect(isRTL("Hello")).toBe(false);
    expect(isRTL("")).toBe(false);
  });
});

describe("isRTLLanguage", () => {
  test("returns true for RTL language codes when multi-language enabled", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      languages: [
        {
          language: {
            id: "l1",
            code: "ar",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            workspaceId: "p1",
          },
          default: true,
          enabled: true,
        },
      ],
    };
    expect(isRTLLanguage(survey, "ar")).toBe(true);
    expect(isRTLLanguage(survey, "he")).toBe(true);
  });

  test("returns false for LTR language codes", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      languages: [
        {
          language: {
            id: "l1",
            code: "en",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            workspaceId: "p1",
          },
          default: true,
          enabled: true,
        },
      ],
    };
    expect(isRTLLanguage(survey, "en")).toBe(false);
  });

  test("checks survey content when no languages configured", () => {
    const survey: TJsWorkspaceStateSurvey = {
      ...baseMockSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "مرحبا" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
    };
    expect(isRTLLanguage(survey, "default")).toBe(true);
  });
});

describe("cn", () => {
  test("joins multiple classes", () => {
    expect(cn("foo", "bar")).toBe("foo bar");
  });

  test("filters out undefined values", () => {
    expect(cn("foo", undefined, "bar")).toBe("foo bar");
  });

  test("filters out empty strings", () => {
    expect(cn("foo", "", "bar")).toBe("foo bar");
  });

  test("merges conflicting tailwind classes (last wins)", () => {
    expect(cn("mb-6", "mb-8")).toBe("mb-8");
  });

  test("merges conflicting min-h classes", () => {
    expect(cn("min-h-40", "min-h-0")).toBe("min-h-0");
  });

  test("merges conflicting padding classes", () => {
    expect(cn("p-4", "p-2")).toBe("p-2");
  });

  test("keeps non-conflicting classes", () => {
    expect(cn("mb-6 block rounded-md", "w-1/4")).toBe("mb-6 block rounded-md w-1/4");
  });

  test("handles single class", () => {
    expect(cn("foo")).toBe("foo");
  });

  test("handles no arguments", () => {
    expect(cn()).toBe("");
  });

  test("handles all undefined", () => {
    expect(cn(undefined, undefined)).toBe("");
  });

  test("handles nested arrays of classes", () => {
    expect(cn(["foo", ["foo", ["foo", "bar"]]])).toBe("foo foo foo bar");
  });

  test("handles nulls, booleans and undefined values", () => {
    expect(cn(null, true, false, undefined, [null, true, false, undefined])).toBe("");
  });
});

describe("mirrorPlacementForDir", () => {
  test("mirrors the horizontal side of every corner placement in RTL", () => {
    expect(mirrorPlacementForDir("bottomRight", "rtl")).toBe("bottomLeft");
    expect(mirrorPlacementForDir("bottomLeft", "rtl")).toBe("bottomRight");
    expect(mirrorPlacementForDir("topRight", "rtl")).toBe("topLeft");
    expect(mirrorPlacementForDir("topLeft", "rtl")).toBe("topRight");
  });

  test("leaves center untouched in RTL — it has no side to flip", () => {
    expect(mirrorPlacementForDir("center", "rtl")).toBe("center");
  });

  test("returns the authored placement unchanged for ltr and auto", () => {
    expect(mirrorPlacementForDir("bottomRight", "ltr")).toBe("bottomRight");
    expect(mirrorPlacementForDir("topLeft", "ltr")).toBe("topLeft");
    expect(mirrorPlacementForDir("bottomRight", "auto")).toBe("bottomRight");
  });

  test("is its own inverse, so a survey switched back to an LTR language returns to its corner", () => {
    const placements = ["bottomRight", "bottomLeft", "topRight", "topLeft", "center"] as const;
    for (const placement of placements) {
      expect(mirrorPlacementForDir(mirrorPlacementForDir(placement, "rtl"), "rtl")).toBe(placement);
    }
  });
});
