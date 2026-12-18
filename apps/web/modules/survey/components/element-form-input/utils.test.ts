import "@testing-library/jest-dom/vitest";
import { TFunction } from "i18next";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { type TI18nString } from "@formbricks/types/i18n";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { createI18nString } from "@/lib/i18n/utils";
import * as i18nUtils from "@/lib/i18n/utils";
import {
  computeRecallItemRemoval,
  determineImageUploaderVisibility,
  getChoiceLabel,
  getEndingCardText,
  getImageUploaderToggleLabel,
  getIndex,
  getMatrixLabel,
  getPlaceHolderById,
  getWelcomeCardText,
  isRequiredToggleDisabled,
  isValueIncomplete,
  listRecallPickerReservedEntries,
  segmentRecallChips,
} from "./utils";

vi.mock("@/lib/i18n/utils", async () => {
  const actual = await vi.importActual("@/lib/i18n/utils");
  return {
    ...actual,
    isLabelValidForAllLanguages: vi.fn(),
  };
});

describe("utils", () => {
  describe("getIndex", () => {
    test("returns null if isChoice is false", () => {
      expect(getIndex("choice-1", false)).toBeNull();
    });

    test("returns index as number if id is properly formatted", () => {
      expect(getIndex("choice-1", true)).toBe(1);
      expect(getIndex("row-2", true)).toBe(2);
    });

    test("returns null if id format is invalid", () => {
      expect(getIndex("invalidformat", true)).toBeNull();
    });
  });

  describe("getChoiceLabel", () => {
    test("returns the choice label from a question", () => {
      const surveyLanguageCodes = ["en"];
      const choiceQuestion = {
        id: "q1",
        type: TSurveyQuestionTypeEnum.MultipleChoiceMulti,
        headline: createI18nString("Question?", surveyLanguageCodes),
        required: true,
        choices: [
          { id: "c1", label: createI18nString("Choice 1", surveyLanguageCodes) },
          { id: "c2", label: createI18nString("Choice 2", surveyLanguageCodes) },
        ],
      } as unknown as TSurveyElement;

      const result = getChoiceLabel(choiceQuestion, 1, surveyLanguageCodes);
      expect(result).toEqual(createI18nString("Choice 2", surveyLanguageCodes));
    });

    test("returns empty i18n string when choice doesn't exist", () => {
      const surveyLanguageCodes = ["en"];
      const choiceQuestion = {
        id: "q1",
        type: TSurveyQuestionTypeEnum.MultipleChoiceMulti,
        headline: createI18nString("Question?", surveyLanguageCodes),
        required: true,
        choices: [],
      } as unknown as TSurveyElement;

      const result = getChoiceLabel(choiceQuestion, 0, surveyLanguageCodes);
      expect(result).toEqual(createI18nString("", surveyLanguageCodes));
    });
  });

  describe("getMatrixLabel", () => {
    test("returns the row label from a matrix question", () => {
      const surveyLanguageCodes = ["en"];
      const matrixQuestion = {
        id: "q1",
        type: TSurveyQuestionTypeEnum.Matrix,
        headline: createI18nString("Matrix Question", surveyLanguageCodes),
        required: true,
        rows: [
          { id: "row-1", label: createI18nString("Row 1", surveyLanguageCodes) },
          { id: "row-2", label: createI18nString("Row 2", surveyLanguageCodes) },
        ],
        columns: [
          { id: "col-1", label: createI18nString("Column 1", surveyLanguageCodes) },
          { id: "col-2", label: createI18nString("Column 2", surveyLanguageCodes) },
        ],
      } as unknown as TSurveyElement;

      const result = getMatrixLabel(matrixQuestion, 1, surveyLanguageCodes, "row");
      expect(result).toEqual(createI18nString("Row 2", surveyLanguageCodes));
    });

    test("returns the column label from a matrix question", () => {
      const surveyLanguageCodes = ["en"];
      const matrixQuestion = {
        id: "q1",
        type: TSurveyQuestionTypeEnum.Matrix,
        headline: createI18nString("Matrix Question", surveyLanguageCodes),
        required: true,
        rows: [
          { id: "row-1", label: createI18nString("Row 1", surveyLanguageCodes) },
          { id: "row-2", label: createI18nString("Row 2", surveyLanguageCodes) },
        ],
        columns: [
          { id: "col-1", label: createI18nString("Column 1", surveyLanguageCodes) },
          { id: "col-2", label: createI18nString("Column 2", surveyLanguageCodes) },
        ],
      } as unknown as TSurveyElement;

      const result = getMatrixLabel(matrixQuestion, 0, surveyLanguageCodes, "column");
      expect(result).toEqual(createI18nString("Column 1", surveyLanguageCodes));
    });

    test("returns empty i18n string when label doesn't exist", () => {
      const surveyLanguageCodes = ["en"];
      const matrixQuestion = {
        id: "q1",
        type: TSurveyQuestionTypeEnum.Matrix,
        headline: createI18nString("Matrix Question", surveyLanguageCodes),
        required: true,
        rows: [],
        columns: [],
      } as unknown as TSurveyElement;

      const result = getMatrixLabel(matrixQuestion, 0, surveyLanguageCodes, "row");
      expect(result).toEqual(createI18nString("", surveyLanguageCodes));
    });
  });

  describe("getWelcomeCardText", () => {
    test("returns welcome card text based on id", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        questions: [],
        welcomeCard: {
          enabled: true,
          headline: createI18nString("Welcome", surveyLanguageCodes),
          buttonLabel: createI18nString("Start", surveyLanguageCodes),
        } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = getWelcomeCardText(survey, "headline", surveyLanguageCodes);
      expect(result).toEqual(createI18nString("Welcome", surveyLanguageCodes));
    });

    test("returns empty i18n string when property doesn't exist", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        questions: [],
        welcomeCard: {
          enabled: true,
          headline: createI18nString("Welcome", surveyLanguageCodes),
        } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      // Accessing a property that doesn't exist on the welcome card
      const result = getWelcomeCardText(survey, "nonExistentProperty", surveyLanguageCodes);
      expect(result).toEqual(createI18nString("", surveyLanguageCodes));
    });
  });

  describe("getEndingCardText", () => {
    test("returns ending card text for endScreen type", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        questions: [],
        welcomeCard: {
          enabled: true,
          headline: createI18nString("Welcome", surveyLanguageCodes),
        } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [
          {
            type: "endScreen",
            headline: createI18nString("End Screen", surveyLanguageCodes),
            subheader: createI18nString("Thanks for your input", surveyLanguageCodes),
          },
        ],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = getEndingCardText(survey, [], "headline", surveyLanguageCodes, 0);
      expect(result).toEqual(createI18nString("End Screen", surveyLanguageCodes));
    });

    test("returns empty i18n string for non-endScreen type", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        questions: [],
        welcomeCard: {
          enabled: true,
          headline: createI18nString("Welcome", surveyLanguageCodes),
        } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [
          {
            type: "redirectToUrl",
            url: "https://example.com",
          },
        ],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = getEndingCardText(survey, [], "headline", surveyLanguageCodes, 0);
      expect(result).toEqual(createI18nString("", surveyLanguageCodes));
    });
  });

  describe("determineImageUploaderVisibility", () => {
    test("returns false for welcome card", () => {
      const result = determineImageUploaderVisibility(-1, []);
      expect(result).toBe(false);
    });

    test("returns true when question has an image URL", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                type: TSurveyQuestionTypeEnum.OpenText,
                headline: createI18nString("Question?", surveyLanguageCodes),
                required: true,
                imageUrl: "https://example.com/image.jpg",
              },
            ],
          },
        ],
        welcomeCard: { enabled: true } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = determineImageUploaderVisibility(0, survey.blocks[0].elements);
      expect(result).toBe(true);
    });

    test("returns true when question has a video URL", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                type: TSurveyQuestionTypeEnum.OpenText,
                headline: createI18nString("Question?", surveyLanguageCodes),
                required: true,
                videoUrl: "https://example.com/video.mp4",
              },
            ],
          },
        ],
        welcomeCard: { enabled: true } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = determineImageUploaderVisibility(0, survey.blocks[0].elements);
      expect(result).toBe(true);
    });

    test("returns false when question has no image or video URL", () => {
      const surveyLanguageCodes = ["en"];
      const survey = {
        id: "survey1",
        name: "Test Survey",
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                type: TSurveyQuestionTypeEnum.OpenText,
                headline: createI18nString("Question?", surveyLanguageCodes),
                required: true,
              },
            ],
          },
        ],
        welcomeCard: { enabled: true } as unknown as TSurvey["welcomeCard"],
        styling: {},
        type: "app",
        triggers: [],
        recontactDays: null,
        endings: [],
        delay: 0,
        pin: null,
      } as unknown as TSurvey;

      const result = determineImageUploaderVisibility(0, survey.blocks[0].elements);
      expect(result).toBe(false);
    });
  });

  describe("getImageUploaderToggleLabel", () => {
    const t = vi.fn((key) => `Translated: ${key}`) as unknown as TFunction;

    test("names the action that opens a closed uploader", () => {
      expect(getImageUploaderToggleLabel(false, t)).toBe(
        "Translated: workspace.surveys.edit.add_photo_or_video"
      );
    });

    test("names the action that hides an open uploader", () => {
      expect(getImageUploaderToggleLabel(true, t)).toBe(
        "Translated: workspace.surveys.edit.hide_photo_or_video"
      );
    });
  });

  describe("getPlaceHolderById", () => {
    test("returns placeholder for headline", () => {
      const t = vi.fn((key) => `Translated: ${key}`) as unknown as TFunction;
      const result = getPlaceHolderById("headline", t);
      expect(result).toBe("Translated: workspace.surveys.edit.your_question_here_recall_information_with");
    });

    test("returns placeholder for subheader", () => {
      const t = vi.fn((key) => `Translated: ${key}`) as unknown as TFunction;
      const result = getPlaceHolderById("subheader", t);
      expect(result).toBe("Translated: workspace.surveys.edit.your_description_here_recall_information_with");
    });

    test("returns empty string for unknown id", () => {
      const t = vi.fn((key) => `Translated: ${key}`) as unknown as TFunction;
      const result = getPlaceHolderById("unknown", t);
      expect(result).toBe("");
    });
  });

  describe("isValueIncomplete", () => {
    beforeEach(() => {
      vi.mocked(i18nUtils.isLabelValidForAllLanguages).mockReset();
    });

    test("returns false when value is undefined", () => {
      const result = isValueIncomplete("label", true, ["en"]);
      expect(result).toBe(false);
    });

    test("returns false when is not invalid", () => {
      const value: TI18nString = { default: "Test" };
      const result = isValueIncomplete("label", false, ["en"], value);
      expect(result).toBe(false);
    });

    test("returns true when all conditions are met", () => {
      vi.mocked(i18nUtils.isLabelValidForAllLanguages).mockReturnValue(false);
      const value: TI18nString = { default: "Test" };
      const result = isValueIncomplete("label", true, ["en"], value);
      expect(result).toBe(true);
    });

    test("returns false when label is valid for all languages", () => {
      vi.mocked(i18nUtils.isLabelValidForAllLanguages).mockReturnValue(true);
      const value: TI18nString = { default: "Test" };
      const result = isValueIncomplete("label", true, ["en"], value);
      expect(result).toBe(false);
    });

    test("returns false when default value is empty and id is a label type", () => {
      vi.mocked(i18nUtils.isLabelValidForAllLanguages).mockReturnValue(false);
      const value: TI18nString = { default: "" };
      const result = isValueIncomplete("label", true, ["en"], value);
      expect(result).toBe(false);
    });

    test("returns false for non-label id", () => {
      vi.mocked(i18nUtils.isLabelValidForAllLanguages).mockReturnValue(false);
      const value: TI18nString = { default: "Test" };
      const result = isValueIncomplete("nonLabelId", true, ["en"], value);
      expect(result).toBe(false);
    });
  });
});

/**
 * ENG-2931. `RecallWrapper` calls this from an effect keyed on the state it writes, so the
 * no-removal case must return `null` — anything else re-enters that effect until React aborts the
 * editor. The removal case has to hand the caller the complete post-removal state in one object,
 * because the caller writes it once.
 */
describe("computeRecallItemRemoval", () => {
  const nameItem = { id: "q1", label: "Name", type: "element" } as const;
  const cityItem = { id: "q2", label: "City", type: "element" } as const;

  test("returns null when every label is still in the rendered text", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi @Name from @City",
      "Hi #recall:q1/fallback:a# from #recall:q2/fallback:b#",
      { q1: "a", q2: "b" }
    );

    expect(result).toBeNull();
  });

  test("returns null for an empty item list", () => {
    expect(computeRecallItemRemoval([], "plain text", "plain text", {})).toBeNull();
  });

  test("drops the missing item, strips its partial label and deletes its fallback", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi @Nam from @City",
      "Hi @Nam from #recall:q2/fallback:b#",
      { q1: "a", q2: "b" }
    );

    // Retained items and fallbacks are returned, not the stale ones the caller passed in.
    expect(result?.recallItems).toEqual([cityItem]);
    expect(result?.fallbacks).toEqual({ q2: "b" });
    // `@Nam` is what the operator's backspace left behind, so that is what gets stripped.
    expect(result?.value).toBe("Hi  from #recall:q2/fallback:b#");
  });

  test("removes several items in one pass", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi  from ",
      "Hi @Nam from @Cit",
      { q1: "a", q2: "b" }
    );

    expect(result?.recallItems).toEqual([]);
    expect(result?.fallbacks).toEqual({});
    expect(result?.value).toBe("Hi  from ");
  });

  test("leaves the caller's fallbacks object untouched", () => {
    const fallbacks = { q1: "a", q2: "b" };
    computeRecallItemRemoval([{ ...nameItem }], "gone", "gone", fallbacks);

    expect(fallbacks).toEqual({ q1: "a", q2: "b" });
  });
});

// The editor paints a rendered headline as a transparent overlay behind the input; every character of
// it has to line up, so the chip must cover exactly the `@Label` that `recallToHeadline` printed.
describe("segmentRecallChips", () => {
  test("splits the rendered text into the runs around each chip", () => {
    expect(segmentRecallChips("Hi @Name from @City!", ["Name", "City"])).toEqual([
      { kind: "text", value: "Hi " },
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " from " },
      { kind: "recall", value: "@City" },
      { kind: "text", value: "!" },
    ]);
  });

  test("chips a label that only reads as a token after its nested blanking", () => {
    // ENG-7858: `replaceRecallInfoWithUnderline` blanks a complete nested token, and the `___` it
    // inserts does not get rescanned, so a label can hold `#recall:a` + `___` + `/fallback:z#` — text
    // that only reads as a complete token afterwards. A matcher that re-parsed it would look up `a___`
    // and paint no chip, leaving the label without its highlight.
    expect(segmentRecallChips("Hi @#recall:a___/fallback:z# there", ["#recall:a___/fallback:z#"])).toEqual([
      { kind: "text", value: "Hi " },
      { kind: "recall", value: "@#recall:a___/fallback:z#" },
      { kind: "text", value: " there" },
    ]);
  });

  test("chips a label at the very start, with no empty run before it", () => {
    expect(segmentRecallChips("@Name and @City", ["Name", "City"])).toEqual([
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " and " },
      { kind: "recall", value: "@City" },
    ]);
  });

  test("chips each occurrence when the same label is held for both", () => {
    // `extractCompleteRecallIds` yields one id per token occurrence, so a text that recalls the same
    // element twice carries the label twice; the second occurrence must not stay unpainted.
    expect(segmentRecallChips("@Name vs @Name", ["Name", "Name"])).toEqual([
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " vs " },
      { kind: "recall", value: "@Name" },
    ]);
  });

  test("keeps the whole text when no label is in it", () => {
    expect(segmentRecallChips("Nothing recalled", ["Name"])).toEqual([
      { kind: "text", value: "Nothing recalled" },
    ]);
  });

  test("returns nothing to paint for an empty text", () => {
    expect(segmentRecallChips("", ["Name"])).toEqual([]);
  });
});

describe("isRequiredToggleDisabled", () => {
  const field = (show: boolean, required: boolean) => ({ show, required });

  test("locks a CTA and leaves other questions alone", () => {
    expect(isRequiredToggleDisabled({ type: "cta" } as unknown as TSurveyElement)).toBe(true);
    expect(isRequiredToggleDisabled({ type: "openText" } as unknown as TSurveyElement)).toBe(false);
    expect(isRequiredToggleDisabled(undefined)).toBe(false);
  });

  test("locks a contact info question whose shown fields are all optional or one is required", () => {
    const contactInfo = (firstNameRequired: boolean, emailRequired: boolean) =>
      ({
        type: "contactInfo",
        firstName: field(true, firstNameRequired),
        lastName: field(false, true),
        email: field(true, emailRequired),
        phone: field(false, false),
        company: field(false, false),
      }) as unknown as TSurveyElement;
    expect(isRequiredToggleDisabled(contactInfo(false, false))).toBe(true);
    expect(isRequiredToggleDisabled(contactInfo(true, false))).toBe(true);
  });

  test("locks an address question whose shown fields are all optional or one is required", () => {
    const address = (cityRequired: boolean, zipRequired: boolean, line1Required = false) =>
      ({
        type: "address",
        addressLine1: field(true, line1Required),
        addressLine2: field(false, true),
        city: field(true, cityRequired),
        state: field(false, false),
        zip: field(true, zipRequired),
        country: field(false, false),
      }) as unknown as TSurveyElement;
    expect(isRequiredToggleDisabled(address(false, false))).toBe(true);
    expect(isRequiredToggleDisabled(address(true, false))).toBe(true);
    expect(isRequiredToggleDisabled(address(false, true))).toBe(true);
    expect(isRequiredToggleDisabled(address(true, true, true))).toBe(true);
  });
});

describe("listRecallPickerReservedEntries", () => {
  // One endScreen and one redirect-URL ending: both are endings, so both may recall the response ID.
  const survey: Pick<TSurvey, "endings"> = {
    endings: [
      { id: "end-screen", type: "endScreen" },
      { id: "redirect", type: "redirectToUrl", url: "https://example.com" },
    ],
  };
  const names = (elementId: string, declared: string[] = []) =>
    listRecallPickerReservedEntries(survey, elementId, declared).map((entry) => entry.name);

  test("offers Response ID on an ending card", () => {
    expect(names("end-screen")).toContain("responseId");
  });

  test("offers Response ID on a redirect-URL ending", () => {
    expect(names("redirect")).toContain("responseId");
  });

  test("does not offer Response ID outside an ending, but still offers the mid-survey fields", () => {
    // A question id, the welcome card, and a workflow email node id (which is no element either, so
    // a "not a question" check would have counted it as an ending).
    for (const elementId of ["question-1", "start", "workflow-node-1"]) {
      expect(names(elementId)).not.toContain("responseId");
      expect(names(elementId)).toContain("url");
    }
  });

  test("does not offer Response ID on an ending when the survey declares its own responseId", () => {
    // A legacy hidden field named responseId keeps owning the name, so the picker would otherwise
    // show two rows with the same label.
    expect(names("end-screen", ["responseId"])).not.toContain("responseId");
  });
});
