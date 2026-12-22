import { createBody, rawCreateBody, survey, workspaceId } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyCreate, prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { V3_SURVEY_DOCUMENT_MAX_BYTES } from "./stored-size";

describe("v3 survey preparation", () => {
  test("prepares a valid create document and derives language side effects", () => {
    const preparation = prepareV3SurveyCreate(createBody);

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) {
      throw new Error("Expected create preparation to succeed");
    }
    expect(preparation.languageRequests).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", default: false, enabled: true },
    ]);
  });

  test("refuses a create whose stored survey would pass the editor-saveable size (ENG-7264)", () => {
    const [block] = createBody.blocks;
    const [element] = block.elements;
    const oversized = {
      ...createBody,
      blocks: [
        {
          ...block,
          elements: [{ ...element, headline: { "en-US": "x".repeat(V3_SURVEY_DOCUMENT_MAX_BYTES) } }],
        },
      ],
    } as typeof createBody;

    const preparation = prepareV3SurveyCreate(oversized);

    expect(!preparation.ok && preparation.validation.invalidParams).toEqual([
      expect.objectContaining({ name: "blocks", code: "limit_exceeded" }),
    ]);
  });

  test("returns validation results instead of throwing for invalid create input", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              buttonUrl: "https://example.com",
            },
          ],
        },
      ],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.buttonUrl",
            code: "unsupported_field",
          }),
        ])
      );
    }
  });

  test("rejects configured languages that are missing from translatable survey content", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      languages: [{ code: "pt-PT", enabled: true }],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.headline",
            code: "missing_translation",
            identifier: "pt-PT",
            referenceType: "language",
          }),
        ])
      );
    }
  });

  // ENG-7037: the editor stores an untranslated text as "" and refuses to publish it; so does this. A
  // draft may hold it (the editor autosaves drafts leniently), so it is refused from the publish on.
  describe.each([
    ["an empty string", ""],
    ["whitespace only", "  \n\t "],
    ["empty rich text", "<p></p>"],
  ])("a configured language whose text is %s", (_label, blank) => {
    const body = (
      overrides: { status?: string; languages?: { code: string; enabled: boolean }[] },
      texts: { headline: Record<string, string>; subheader?: Record<string, string> }
    ) => ({
      ...rawCreateBody,
      ...overrides,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              headline: texts.headline,
              ...(texts.subheader ? { subheader: texts.subheader } : {}),
            },
          ],
        },
      ],
    });
    const translated = { "en-US": "What should we improve?", "de-DE": blank };
    const missingTranslations = (raw: ReturnType<typeof body>) => {
      const preparation = prepareV3SurveyCreateInput(raw);
      return preparation.ok
        ? undefined
        : preparation.validation.invalidParams.filter((param) => param.code === "missing_translation");
    };

    test("is reported as a missing translation once the survey is not a draft", () => {
      expect(missingTranslations(body({ status: "inProgress" }, { headline: translated }))).toEqual([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline",
          code: "missing_translation",
          identifier: "de-DE",
          referenceType: "language",
        }),
      ]);
    });

    test("is accepted in a draft, which the editor saves before it is translated", () => {
      expect(prepareV3SurveyCreateInput(body({ status: "draft" }, { headline: translated })).ok).toBe(true);
    });

    test("is accepted when the language is disabled", () => {
      // An import turns a language off for the texts its source lacked, and leaves them blank.
      const raw = body(
        { status: "inProgress", languages: [{ code: "de-DE", enabled: false }] },
        { headline: translated }
      );

      expect(prepareV3SurveyCreateInput(raw).ok).toBe(true);
    });

    test("is accepted when the default language is blank as well", () => {
      // An optional text left empty everywhere is the editor's own shape for "no text", not a gap.
      const raw = body(
        { status: "inProgress" },
        {
          headline: { "en-US": "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
          subheader: { "en-US": "", "de-DE": blank },
        }
      );

      expect(prepareV3SurveyCreateInput(raw).ok).toBe(true);
    });
  });

  test("rejects partial derived translations before internal survey validation", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          elements: [
            {
              ...rawCreateBody.blocks[0].elements[0],
              subheader: { "en-US": "Tell us more" },
            },
          ],
        },
      ],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.subheader",
            code: "missing_translation",
            identifier: "de-DE",
            referenceType: "language",
          }),
        ])
      );
    }
  });

  test("rejects metadata translations that are missing configured languages", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      metadata: {
        title: { "en-US": "Product Feedback" },
      },
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "metadata.title",
            code: "missing_translation",
            identifier: "de-DE",
            referenceType: "language",
          }),
        ])
      );
    }
  });

  test("rejects undeclared locale keys in translatable survey content", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      languages: [],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.headline.de-DE",
            code: "unsupported_locale",
            identifier: "de-DE",
            referenceType: "language",
          }),
        ])
      );
    }
  });

  test("rejects undeclared locale keys in translatable metadata fields", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      metadata: {
        title: { "en-US": "Product Feedback", "fr-FR": "Retour produit" },
      },
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "metadata.title.fr-FR",
            code: "unsupported_locale",
            identifier: "fr-FR",
            referenceType: "language",
          }),
        ])
      );
    }
  });

  test("returns language and reference validation issues together", () => {
    const preparation = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      languages: [{ code: "pt-PT", enabled: true }],
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logicFallback: "clmiss12345678901234567890",
        },
      ],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.headline",
            code: "missing_translation",
          }),
          expect.objectContaining({
            name: "blocks.0.logicFallback",
            code: "dangling_reference",
          }),
        ])
      );
    }
  });

  test("parses a stored survey above a request array cap, and still refuses the cap on the request (ENG-3384)", () => {
    // The caps bound request input. A survey the editor built with more items than a cap has to stay
    // editable through v3 and MCP: on the first cut of the fix, a name-only patch of a 101-variable
    // survey returned 422 `stored_survey_invalid` (review on #9423).
    const variables = Array.from({ length: 101 }, (_unused, index) => ({
      id: `clvar${String(index).padStart(21, "0")}`,
      name: `score_${index}`,
      type: "number",
      value: 0,
    }));
    const oversizedStoredSurvey = { ...survey, variables } as unknown as TSurvey;

    const renamed = prepareV3SurveyPatchInput(oversizedStoredSurvey, { name: "Renamed" });
    expect(renamed.ok).toBe(true);

    const resent = prepareV3SurveyPatchInput(oversizedStoredSurvey, { variables });
    expect(resent.ok).toBe(false);
    if (!resent.ok) {
      expect(resent.origin).toBe("request");
      expect(resent.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "variables", reason: "Too big: expected array to have <=100 items" }),
      ]);
    }
  });

  test("a draft holding an unfinished show condition stays patchable, without that condition", () => {
    // Autosave stores the row an author has not filled in yet. Parsed strictly, it made every patch
    // of the survey fail as `stored_survey_invalid` (review on #9655).
    const finished = {
      id: "cnd1",
      leftOperand: { type: "visit", value: "timeOnSite" },
      operator: "isGreaterThanOrEqual",
      rightOperand: { type: "static", value: 30 },
    };
    const unfinished = {
      id: "cnd2",
      leftOperand: { type: "page", value: "currentUrl" },
      operator: "pathIsAnyOf",
    };
    const draftAppSurvey = {
      ...survey,
      type: "app",
      displayOption: "displayOnce",
      displayPercentage: null,
      displayLimit: null,
      recontactDays: null,
      autoClose: null,
      autoComplete: null,
      delay: 0,
      triggers: [],
      segment: null,
      showConditions: { id: "grp1", connector: "and", conditions: [finished, unfinished] },
    } as unknown as TSurvey;

    const renamed = prepareV3SurveyPatchInput(draftAppSurvey, { name: "Renamed" });

    expect(renamed.ok).toBe(true);
    expect(renamed.ok && renamed.document.distribution?.showConditions).toEqual({
      id: "grp1",
      connector: "and",
      conditions: [finished],
    });
  });

  test("applies a patch over the current document before validating references", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logicFallback: "clmiss12345678901234567890",
        },
      ],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "blocks.0.logicFallback" })])
      );
    }
  });

  test("rejects a changed server-owned field with read_only_field (ENG-3069)", () => {
    // Echoing the value GET returned is a no-op; changing one is the error. workspaceId here matches
    // the survey, so only defaultLanguage is reported.
    const preparation = prepareV3SurveyPatchInput(survey, {
      name: "Renamed",
      workspaceId,
      defaultLanguage: "de-DE",
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({
          name: "defaultLanguage",
          code: "read_only_field",
          identifier: "de-DE",
          referenceType: "language",
        }),
      ]);
    }
  });
});
