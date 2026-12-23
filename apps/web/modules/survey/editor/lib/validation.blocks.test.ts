import { surveyLanguagesEnabled } from "./__mocks__/validation-fixtures";
import { TFunction } from "i18next";
import { describe, expect, test, vi } from "vitest";
import { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum, TSurveyOpenTextElement } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyLanguage, ZSurvey } from "@formbricks/types/surveys/types";
import { TValidateIdErrorCode } from "@formbricks/types/surveys/validation";
import * as validation from "./validation";

describe("validation.validateSurveyElementsInBatch", () => {
  const q2Valid: TSurveyOpenTextElement = {
    id: "q2",
    type: TSurveyElementTypeEnum.OpenText,
    headline: { default: "Q2", en: "Q2", de: "Q2" },
    inputType: "text",
    charLimit: {
      enabled: true,
      max: 100,
      min: 0,
    },
    required: false,
  };

  const q2Invalid: TSurveyOpenTextElement = {
    id: "q2",
    type: TSurveyElementTypeEnum.OpenText,
    headline: { default: "Q2", en: "Q2", de: "" },
    inputType: "text",
    charLimit: {
      enabled: true,
      max: 100,
      min: 0,
    },
    required: false,
  };

  test("should return empty array if invalidElements is null", () => {
    expect(validation.validateSurveyElementsInBatch(q2Valid, null, surveyLanguagesEnabled)).toEqual([]);
  });

  test("should add element.id if element is invalid and not already in list", () => {
    const invalidElements = ["q1"];
    expect(
      validation.validateSurveyElementsInBatch(q2Invalid, invalidElements, surveyLanguagesEnabled)
    ).toEqual(["q1", "q2"]);
  });

  test("should not add element.id if element is invalid but already in list", () => {
    const invalidElements = ["q1", "q2"];
    expect(
      validation.validateSurveyElementsInBatch(q2Invalid, invalidElements, surveyLanguagesEnabled)
    ).toEqual(["q1", "q2"]);
  });

  test("should remove element.id if element is valid and in list", () => {
    const invalidElements = ["q1", "q2"];
    expect(
      validation.validateSurveyElementsInBatch(q2Valid, invalidElements, surveyLanguagesEnabled)
    ).toEqual(["q1"]);
  });

  test("should not change list if element is valid and not in list", () => {
    const invalidElements = ["q1"];
    const validateElementSpy = vi.spyOn(validation, "validateElement");
    validateElementSpy.mockReturnValue(true);
    const result = validation.validateSurveyElementsInBatch(
      q2Valid,
      [...invalidElements],
      surveyLanguagesEnabled
    );
    expect(result).toEqual(["q1"]);
  });
});

describe("validation.getValidateIdErrorMessage", () => {
  const mockT: TFunction = ((key: string, params?: Record<string, string>) => {
    if (!params) return key;
    return Object.entries(params).reduce((str, [k, v]) => str.replace(`{${k}}`, v), key);
  }) as TFunction;

  test("rejects an unknown ID validation error", () => {
    const error = { code: "unsupported" as unknown as TValidateIdErrorCode, field: "score" };
    expect(() => validation.getValidateIdErrorMessage(error, mockT)).toThrow("Unhandled ID validation error");
  });

  test("returns translated message for Empty error code", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.Empty, field: "" },
      mockT
    );
    expect(result).toContain("validate_id_empty");
  });

  test("returns translated message for Duplicate error code", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.Duplicate, field: "test" },
      mockT
    );
    expect(result).toContain("validate_id_duplicate");
  });

  test("returns translated message for Reserved error code with field name", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.Reserved, field: "userId" },
      mockT
    );
    expect(result).toContain("validate_id_reserved");
  });

  test("returns translated message for HasSpaces error code", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.HasSpaces, field: "my field" },
      mockT
    );
    expect(result).toContain("validate_id_no_spaces");
  });

  test("returns translated message for InvalidChars error code", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.InvalidChars, field: "field!" },
      mockT
    );
    expect(result).toContain("validate_id_invalid_chars");
  });

  test("returns a distinct message for NotSafeIdentifier error code", () => {
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.NotSafeIdentifier, field: "Legacy-Field" },
      mockT
    );
    expect(result).toContain("validate_id_not_safe_identifier");
    expect(result).not.toContain("validate_id_invalid_chars");
  });

  test("asks for the sentence alone, with no entity to interpolate", () => {
    // The `{type}` placeholder is gone with the cards that shared these strings, so a second lookup
    // for "Hidden field" or "Variable" is the regression to catch: it would mean the sentences had
    // drifted back to naming an entity this function no longer knows about.
    const spyT = vi.fn().mockReturnValue("translated");
    const result = validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.Empty, field: "" },
      spyT as unknown as TFunction
    );

    expect(spyT).toHaveBeenCalledTimes(1);
    expect(spyT).toHaveBeenCalledWith("workspace.surveys.edit.validate_id_empty");
    expect(result).toBe("translated");
  });

  test("passes the refused field for Reserved, and nothing else", () => {
    const spyT = vi.fn().mockReturnValue("translated");

    validation.getValidateIdErrorMessage(
      { code: TValidateIdErrorCode.Reserved, field: "userId" },
      spyT as unknown as TFunction
    );

    expect(spyT).toHaveBeenCalledTimes(1);
    expect(spyT).toHaveBeenCalledWith("workspace.surveys.edit.validate_id_reserved", {
      field: "userId",
    });
  });
});

describe("validation.isBlockLogicItemValid", () => {
  // A fully schema-valid rule: a real cuid id, an "and" condition group and a
  // jumpToBlock action pointing at a valid block id.
  const validLogicItem: TSurveyBlockLogic = {
    id: "cs8fnvm1v9d8x1234567890ab",
    conditions: {
      id: "n1x8fq7z9v2c3b4m5k6j7h8g",
      connector: "and",
      conditions: [],
    },
    actions: [
      {
        id: "aq7z9v2c3b4m5k6j7h8g1x8f",
        objective: "jumpToBlock",
        target: "bx8fq7z9v2c3b4m5k6j7h8ga",
      },
    ],
  };

  test("returns true for a schema-valid conditional-logic rule", () => {
    expect(validation.isBlockLogicItemValid(validLogicItem)).toBe(true);
  });

  test("returns false when a jumpToBlock action has an empty target", () => {
    const emptyJumpTarget: TSurveyBlockLogic = {
      ...validLogicItem,
      actions: [{ id: "aq7z9v2c3b4m5k6j7h8g1x8f", objective: "jumpToBlock", target: "" }],
    };

    expect(validation.isBlockLogicItemValid(emptyJumpTarget)).toBe(false);
  });

  test("returns false when a condition is missing its required right operand", () => {
    const missingRightOperand: TSurveyBlockLogic = {
      ...validLogicItem,
      conditions: {
        id: "n1x8fq7z9v2c3b4m5k6j7h8g",
        connector: "and",
        conditions: [
          {
            id: "cx8fq7z9v2c3b4m5k6j7h8ga",
            leftOperand: { type: "element", value: "element-1" },
            // "equals" requires a right operand, which is intentionally omitted.
            operator: "equals",
          },
        ],
      },
    };

    expect(validation.isBlockLogicItemValid(missingRightOperand)).toBe(false);
  });

  test("returns false when the rule id is not a valid cuid", () => {
    expect(validation.isBlockLogicItemValid({ ...validLogicItem, id: "logic-1" })).toBe(false);
  });
});

describe("ZSurvey element issues reach the editor with a usable path", () => {
  const buildLanguage = (id: string, code: string, isDefault: boolean): TSurveyLanguage => ({
    language: {
      id,
      code,
      alias: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "cl9dsxhzt0000qz0h5z6z6z62",
    },
    default: isDefault,
    enabled: true,
  });

  const buildSurveyWithElement = (element: Record<string, unknown>) => ({
    id: "cl9dsxhzt0000qz0h5z6z6z61",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "Matrix survey",
    type: "link",
    workspaceId: "cl9dsxhzt0000qz0h5z6z6z62",
    createdBy: null,
    visibility: "workspace",
    ownerId: null,
    visibilityVersion: 0,
    visibilityProjectedVersion: 0,
    visibilityChangedAt: null,
    visibilityChangedById: null,
    status: "draft",
    publishOn: null,
    closeOn: null,
    displayOption: "displayOnce",
    autoClose: null,
    triggers: [],
    recontactDays: null,
    displayLimit: null,
    welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
    questions: [],
    blocks: [{ id: "block1", name: "Block 1", elements: [element] }],
    endings: [],
    hiddenFields: { enabled: false },
    delay: 0,
    displayPercentage: null,
    autoComplete: null,
    surveyClosedMessage: { enabled: false },
    workspaceOverwrites: null,
    recaptcha: null,
    singleUse: null,
    styling: null,
    segment: null,
    languages: [
      buildLanguage("cl9dsxhzt0000qz0h5z6z6z6a", "en", true),
      buildLanguage("cl9dsxhzt0000qz0h5z6z6z6b", "de", false),
    ],
    showLanguageSwitch: false,
    isVerifyEmailEnabled: false,
    variables: [],
    followUps: [],
    isBackButtonHidden: false,
    isAutoProgressingEnabled: true,
    metadata: {},
    slug: null,
    isCaptureIpEnabled: false,
    isAnonymizeResponsesEnabled: false,
  });

  // A matrix element whose second row label has no value for the enabled `de` language. This is the
  // shape a survey ends up in when a translation is dropped, and it must not parse.
  const buildSurveyWithBrokenMatrixRow = () =>
    buildSurveyWithElement({
      id: "matrix1",
      type: "matrix",
      headline: { default: "How satisfied are you?", de: "Wie zufrieden sind Sie?" },
      required: true,
      rows: [
        { id: "r1", label: { default: "Design", de: "Design" } },
        { id: "r2", label: { default: "Performance", de: undefined } },
      ],
      columns: [{ id: "c1", label: { default: "Good", de: "Gut" } }],
    });

  // The shape that blocked the reported survey: a multi-select whose ordering holds a value the
  // enum does not know. `shuffleOption` is what the author has to fix, so the toast has to name it.
  const buildSurveyWithShuffleOption = (shuffleOption: unknown) =>
    buildSurveyWithElement({
      id: "choice1",
      type: "multipleChoiceMulti",
      headline: { default: "What got in the way?", de: "Was stand im Weg?" },
      required: true,
      shuffleOption,
      choices: [
        { id: "c1", label: { default: "Time", de: "Zeit" } },
        { id: "c2", label: { default: "Budget", de: "Budget" } },
      ],
    });

  test("a matrix row label missing an enabled language points at the row, not at the element", () => {
    const result = ZSurvey.safeParse(buildSurveyWithBrokenMatrixRow());

    expect(result.success).toBe(false);
    const issue = result.error?.issues[0];

    // Before the element union was discriminated, this was a single `invalid_union` issue at
    // ["blocks", 0, "elements", 0] carrying Zod's bare "Invalid input" — no field, nothing actionable.
    expect(issue?.path).toEqual(["blocks", 0, "elements", 0, "rows", 1, "label", "de"]);
  });

  test("an out-of-enum shuffleOption points at the field, not at the element", () => {
    const result = ZSurvey.safeParse(buildSurveyWithShuffleOption("random"));

    expect(result.success).toBe(false);
    const issue = result.error?.issues[0];

    // On the plain union this was ["blocks", 0, "elements", 0] with the bare "Invalid input" the
    // customer saw. The field name is the one word an author needs to unblock themselves.
    expect(issue?.path).toEqual(["blocks", 0, "elements", 0, "shuffleOption"]);
    expect(issue?.code).toBe("invalid_value");
  });

  test("an empty shuffleOption is healed on read rather than blocking publish", () => {
    const result = ZSurvey.safeParse(buildSurveyWithShuffleOption(""));

    expect(result.success).toBe(true);
    expect(result.data?.blocks[0].elements[0]).toMatchObject({ shuffleOption: undefined });
  });

  test("an empty shuffleOption on a matrix falls back to its default", () => {
    const survey = buildSurveyWithElement({
      id: "matrix1",
      type: "matrix",
      headline: { default: "How satisfied are you?", de: "Wie zufrieden sind Sie?" },
      required: true,
      shuffleOption: "",
      rows: [{ id: "r1", label: { default: "Design", de: "Design" } }],
      columns: [{ id: "c1", label: { default: "Good", de: "Gut" } }],
    });
    const result = ZSurvey.safeParse(survey);

    expect(result.success).toBe(true);
    expect(result.data?.blocks[0].elements[0]).toMatchObject({ shuffleOption: "none" });
  });
});

// ENG-2581: the editor stopped disabling Save / Save & Close / Publish for a missing trigger and
// now blocks the click instead, so this predicate is what decides whether the click is refused. It is
// the server's publish rule itself (`lib/survey/publish-rule.ts`), so the two can't drift.
describe("validation.isMissingRequiredTrigger", () => {
  const appSurveyWithoutTriggers = { type: "app", triggers: [] } as unknown as TSurvey;

  test.each(["inProgress", "paused", "completed"] as const)(
    "refuses an app survey with no trigger heading for %s",
    (targetStatus) => {
      expect(validation.isMissingRequiredTrigger(appSurveyWithoutTriggers, targetStatus, false)).toBe(true);
    }
  );

  test("publishes an app survey with no trigger of its own when a creative opens it (ENG-3994)", () => {
    expect(validation.isMissingRequiredTrigger(appSurveyWithoutTriggers, "inProgress", true)).toBe(false);
  });

  test("lets an app survey with no trigger be saved as a draft", () => {
    expect(validation.isMissingRequiredTrigger(appSurveyWithoutTriggers, "draft", false)).toBe(false);
  });

  test("lets a link survey publish with no trigger", () => {
    expect(
      validation.isMissingRequiredTrigger(
        { type: "link", triggers: [] } as unknown as TSurvey,
        "inProgress",
        false
      )
    ).toBe(false);
  });

  test("lets an app survey with a trigger publish", () => {
    const withTrigger = {
      type: "app",
      triggers: [{ actionClass: { id: "action1", name: "Click" } }],
    } as unknown as TSurvey;

    expect(validation.isMissingRequiredTrigger(withTrigger, "inProgress", false)).toBe(false);
  });

  test.each([
    ["a null triggers array", null],
    ["an undefined triggers array", undefined],
    ["a hole left by a removed trigger", [undefined]],
  ])("treats %s as no trigger", (_case, triggers) => {
    expect(
      validation.isMissingRequiredTrigger(
        { type: "app", triggers } as unknown as TSurvey,
        "inProgress",
        false
      )
    ).toBe(true);
  });
});
