import { rawCreateBody, survey } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyPatchInput } from "./prepare";
import { ZV3CreateSurveyBody } from "./schemas";

describe("prepareV3SurveyPatchInput published lock (ENG-6783)", () => {
  const apple = { id: "apple", label: { "en-US": "Apple", "de-DE": "Apfel" }, code: "1" };
  const pear = { id: "pear", label: { "en-US": "Pear", "de-DE": "Birne" }, code: "2" };
  const plum = { id: "plum", label: { "en-US": "Plum", "de-DE": "Pflaume" }, code: "3" };

  const lockedBlock = (overrides: Record<string, unknown> = {}) => ({
    id: "clbk1234567890123456789012",
    name: "Main Block",
    elements: [
      {
        id: "fruit",
        type: "multipleChoiceSingle",
        headline: { "en-US": "Pick one", "de-DE": "Wähle eins" },
        required: true,
        code: "fruit",
        choices: [apple, pear, plum],
        ...overrides,
      },
    ],
  });

  const storedWith = (status: TSurvey["status"]) => ({
    ...survey,
    status,
    blocks: ZV3CreateSurveyBody.parse({ ...rawCreateBody, blocks: [lockedBlock()] }).blocks,
  });

  const invalidParamsOf = (stored: TSurvey, blocks: unknown[]) => {
    const preparation = prepareV3SurveyPatchInput(stored, { blocks });
    return preparation.ok ? null : preparation.validation.invalidParams;
  };

  test.each([
    ["a question code", { code: "renamed" }, "immutable_question_code", "blocks.0.elements.0.code"],
    [
      "an answer code",
      { choices: [{ ...apple, code: "9" }, pear, plum] },
      "immutable_answer_code",
      "blocks.0.elements.0.choices.0.code",
    ],
    [
      "option text in the default language",
      { choices: [{ ...apple, label: { "en-US": "Apples", "de-DE": "Apfel" } }, pear, plum] },
      "immutable_option_text",
      "blocks.0.elements.0.choices.0.label.en-US",
    ],
    [
      "option text in another language",
      { choices: [{ ...apple, label: { "en-US": "Apple", "de-DE": "Äpfel" } }, pear, plum] },
      "immutable_option_text",
      "blocks.0.elements.0.choices.0.label.de-DE",
    ],
    [
      "an option that existed at launch (deleted)",
      { choices: [apple, plum] },
      "immutable_option_deletion",
      "blocks.0.elements.0.choices",
    ],
    [
      "the question type",
      { type: "multipleChoiceMulti" },
      "immutable_question_type",
      "blocks.0.elements.0.type",
    ],
  ])("refuses %s on a published survey", (_label, change, code, name) => {
    const params = invalidParamsOf(storedWith("inProgress"), [lockedBlock(change)]);

    expect(params).toEqual([expect.objectContaining({ code, name, referenceType: "element" })]);
  });

  test("refuses a changed form field code on a published survey, by its path", () => {
    const formBlock = (code: string) => ({
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [
        {
          id: "org",
          type: "formFields",
          headline: { "en-US": "Your organization", "de-DE": "Ihre Organisation" },
          required: false,
          code: "org",
          fields: [{ id: "name", label: { "en-US": "Name", "de-DE": "Name" }, required: false, code }],
        },
      ],
    });
    const stored = {
      ...survey,
      status: "inProgress" as const,
      blocks: ZV3CreateSurveyBody.parse({ ...rawCreateBody, blocks: [formBlock("org_1")] }).blocks,
    };

    expect(invalidParamsOf(stored, [formBlock("org_name")])).toEqual([
      expect.objectContaining({
        code: "immutable_question_code",
        name: "blocks.0.elements.0.fields.0.code",
      }),
    ]);
  });

  describe("unlocked option texts (ADR 0069)", () => {
    const renamed = [{ ...apple, label: { "en-US": "Apples", "de-DE": "Äpfel" } }, pear, plum];
    const unlock = (language: string) => ({
      elementId: "fruit",
      list: "choices",
      optionId: "apple",
      language,
    });

    test("lets exactly the unlocked texts change, the default language named by its code", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [lockedBlock({ choices: renamed })],
        unlockedOptionTexts: [unlock("en-US"), unlock("de-DE")],
      });

      expect(preparation.ok).toBe(true);
    });

    test("resolves an unlock's language the way a label key resolves, whatever its letter case", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [lockedBlock({ choices: renamed })],
        unlockedOptionTexts: [unlock("EN-us"), unlock("de-de")],
      });

      expect(preparation.ok).toBe(true);
    });

    // `default` is the document's internal key, not a language code: it unlocks nothing on the wire.
    test("unlocks nothing for a language the survey cannot resolve, the internal default key included", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [
          lockedBlock({
            choices: [{ ...apple, label: { "en-US": "Apples", "de-DE": "Apfel" } }, pear, plum],
          }),
        ],
        unlockedOptionTexts: [unlock("default")],
      });

      expect(preparation.ok ? null : preparation.validation.invalidParams).toEqual([
        expect.objectContaining({
          code: "immutable_option_text",
          name: "blocks.0.elements.0.choices.0.label.en-US",
        }),
      ]);
    });

    test("still refuses a changed text that was not unlocked, naming it on the wire", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [lockedBlock({ choices: renamed })],
        unlockedOptionTexts: [unlock("de-DE")],
      });

      expect(preparation.ok ? null : preparation.validation.invalidParams).toEqual([
        expect.objectContaining({
          code: "immutable_option_text",
          name: "blocks.0.elements.0.choices.0.label.en-US",
          // The entry to add, in the wire's language code, so an agent can ask the person and retry.
          reason: expect.stringContaining(
            'add {"elementId":"fruit","list":"choices","optionId":"apple","language":"en-US"} to unlockedOptionTexts'
          ),
        }),
      ]);
    });

    test("refuses a text another option has or had", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [
          lockedBlock({ choices: [{ ...apple, label: { "en-US": "Pear", "de-DE": "Apfel" } }, pear, plum] }),
        ],
        unlockedOptionTexts: [unlock("en-US")],
      });

      expect(preparation.ok ? null : preparation.validation.invalidParams).toEqual([
        expect.objectContaining({
          code: "reused_option_text",
          name: "blocks.0.elements.0.choices.0.label.en-US",
        }),
      ]);
    });

    test("accepts the earlier texts GET returned and ignores them", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [
          lockedBlock({ choices: [{ ...apple, earlierLabels: { "en-US": ["Invented"] } }, pear, plum] }),
        ],
      });

      expect(preparation.ok).toBe(true);
    });

    test("refuses an unlock with a list options cannot be in", () => {
      const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
        blocks: [lockedBlock()],
        unlockedOptionTexts: [{ ...unlock("en-US"), list: "headline" }],
      });

      expect(preparation.ok).toBe(false);
    });
  });

  test.each(["paused", "completed"] as const)("also refuses on a %s survey", (status) => {
    expect(invalidParamsOf(storedWith(status), [lockedBlock({ code: "renamed" })])).toEqual([
      expect.objectContaining({ code: "immutable_question_code" }),
    ]);
  });

  test("lets a draft change all of it", () => {
    const preparation = prepareV3SurveyPatchInput(storedWith("draft"), {
      blocks: [
        lockedBlock({
          code: "renamed",
          type: "multipleChoiceMulti",
          choices: [{ ...apple, label: { "en-US": "Apples", "de-DE": "Äpfel" }, code: "9" }, plum],
        }),
      ],
    });

    expect(preparation.ok).toBe(true);
  });

  test("lets a published survey add an option and edit the headline", () => {
    const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
      blocks: [
        lockedBlock({
          headline: { "en-US": "Pick one, please", "de-DE": "Bitte wähle eins" },
          choices: [apple, pear, plum, { id: "fig", label: { "en-US": "Fig", "de-DE": "Feige" } }],
        }),
      ],
    });

    expect(preparation.ok).toBe(true);
  });

  test("lets a published survey keep its codes when the client omits them", () => {
    const { code: _appleCode, ...appleWithoutCode } = apple;
    const { code: _pearCode, ...pearWithoutCode } = pear;
    const { code: _plumCode, ...plumWithoutCode } = plum;
    const preparation = prepareV3SurveyPatchInput(storedWith("inProgress"), {
      blocks: [
        lockedBlock({ code: undefined, choices: [appleWithoutCode, pearWithoutCode, plumWithoutCode] }),
      ],
    });

    expect(preparation.ok).toBe(true);
  });
});
