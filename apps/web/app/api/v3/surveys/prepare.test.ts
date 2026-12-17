import { describe, expect, test, vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { ZSurveyDateElement } from "@formbricks/types/surveys/elements";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyCreate, prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { type TV3SurveyDocument, ZV3CreateSurveyBody } from "./schemas";
import { serializeV3SurveyResource } from "./serializers";
import { V3_SURVEY_DOCUMENT_MAX_BYTES } from "./stored-size";
import { getV3SurveyIntroducedMediaInvalidParams } from "./validation";

// ENG-3282: marker off, a session user — every survey reads as workspace-visible, no controls.
const TEST_VISIBILITY = {
  actorContext: { enforced: false, isOrganizationAdmin: false, kind: "user", userId: "user_1" },
  gates: { entitled: false, ready: false },
  ownerName: null,
} as const;

vi.mock("server-only", () => ({}));

const workspaceId = "clxx1234567890123456789012";

const rawCreateBody = {
  workspaceId,
  name: "Product Feedback",
  defaultLanguage: "en-US",
  languages: [{ code: "de-DE", enabled: true }],
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: { "en-US": "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
          required: true,
        },
      ],
    },
  ],
};

const createBody = ZV3CreateSurveyBody.parse(rawCreateBody);

const survey = {
  id: "clsv1234567890123456789012",
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  name: "Product Feedback",
  type: "link",
  status: "draft",
  metadata: {},
  languages: [
    {
      language: {
        id: "cllangdede000000000000000",
        code: "de-DE",
        alias: null,
        workspaceId,
        createdAt: new Date("2026-04-21T10:00:00.000Z"),
        updatedAt: new Date("2026-04-21T10:00:00.000Z"),
      },
      default: false,
      enabled: true,
    },
    {
      language: {
        id: "cllangenus000000000000000",
        code: "en-US",
        alias: null,
        workspaceId,
        createdAt: new Date("2026-04-21T10:00:00.000Z"),
        updatedAt: new Date("2026-04-21T10:00:00.000Z"),
      },
      default: true,
      enabled: true,
    },
  ],
  questions: [],
  welcomeCard: { enabled: false },
  blocks: createBody.blocks,
  endings: [],
  hiddenFields: { enabled: false },
  variables: [],
} as unknown as TSurvey;

function createLegacyLanguageSurvey(code: string, options?: { defaultLanguage?: string }): TSurvey {
  const defaultLanguage = options?.defaultLanguage ?? code;
  const defaultLanguageEntry = {
    language: {
      id: `cllang${defaultLanguage.replaceAll("-", "").toLowerCase()}000000000000000`,
      code: defaultLanguage,
      alias: null,
      workspaceId,
      createdAt: new Date("2026-04-21T10:00:00.000Z"),
      updatedAt: new Date("2026-04-21T10:00:00.000Z"),
    },
    default: true,
    enabled: true,
  };
  const legacyLanguageEntry =
    code === defaultLanguage
      ? null
      : {
          language: {
            id: `cllang${code.replaceAll("-", "").toLowerCase()}000000000000000`,
            code,
            alias: null,
            workspaceId,
            createdAt: new Date("2026-04-21T10:00:00.000Z"),
            updatedAt: new Date("2026-04-21T10:00:00.000Z"),
          },
          default: false,
          enabled: true,
        };

  return {
    ...survey,
    name: `Legacy ${code} survey`,
    languages: legacyLanguageEntry ? [legacyLanguageEntry, defaultLanguageEntry] : [defaultLanguageEntry],
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Legacy Block",
        elements: [
          {
            id: "legacy_feedback",
            type: "openText",
            headline:
              code === defaultLanguage
                ? { default: "Tell us more" }
                : { default: "Tell us more", [code]: "Tell us more translated" },
            required: true,
          },
        ],
      },
    ],
  } as unknown as TSurvey;
}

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

  test("rejects a changed id, workspaceId, type, createdAt or archivedAt", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["id", { id: "clsvzzzzzzzzzzzzzzzzzzzzzz" }],
      ["workspaceId", { workspaceId: "clwszzzzzzzzzzzzzzzzzzzzzz" }],
      ["type", { type: "app" }],
      ["createdAt", { createdAt: "2020-01-01T00:00:00.000Z" }],
      ["archivedAt", { archivedAt: "2020-01-01T00:00:00.000Z" }],
    ];

    for (const [field, patch] of cases) {
      const preparation = prepareV3SurveyPatchInput(survey, { name: "Renamed", ...patch });
      expect(preparation.ok, field).toBe(false);
      if (!preparation.ok) {
        expect(preparation.validation.invalidParams).toEqual([
          expect.objectContaining({ name: field, code: "read_only_field" }),
        ]);
      }
    }
  });

  test("rejects patch language changes that try to move the default language", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      languages: [{ code: "de-DE", default: true, enabled: true }],
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "languages.0.default",
            reason: "The default language entry must match defaultLanguage",
          }),
        ])
      );
    }
  });

  test("preserves omitted fields while replacing provided top-level patch fields", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      name: "Updated Product Feedback",
      metadata: {
        title: { "en-US": "Updated title", "de-DE": "Aktualisierter Titel" },
      },
    });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) {
      throw new Error("Expected patch preparation to succeed");
    }
    expect(preparation.document).toMatchObject({
      name: "Updated Product Feedback",
      metadata: { title: { default: "Updated title", "de-DE": "Aktualisierter Titel" } },
      blocks: survey.blocks,
      hiddenFields: survey.hiddenFields,
    });
  });

  test("patches the name of a survey with an existing legacy language-only code", () => {
    const preparation = prepareV3SurveyPatchInput(
      createLegacyLanguageSurvey("vi", { defaultLanguage: "en-US" }),
      {
        name: "Updated legacy vi survey",
      }
    );

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) {
      throw new Error("Expected patch preparation to succeed");
    }
    expect(preparation.document.name).toBe("Updated legacy vi survey");
    expect(preparation.document.languages).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "vi", default: false })])
    );
    expect(preparation.languageRequests).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "vi", default: false })])
    );
  });

  test("preserves canonical translation keys during patch preparation", () => {
    const preparation = prepareV3SurveyPatchInput(
      createLegacyLanguageSurvey("hi-IN", { defaultLanguage: "en-US" }),
      {
        name: "Updated hi-IN survey",
      }
    );

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) {
      throw new Error("Expected patch preparation to succeed");
    }
    expect(preparation.document.languages).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "hi-IN", default: false })])
    );
    expect(preparation.document.blocks[0].elements[0]).toMatchObject({
      headline: { default: "Tell us more", "hi-IN": "Tell us more translated" },
    });
    expect(preparation.languageRequests).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "hi-IN", default: false })])
    );
  });

  test("patches translatable metadata for a survey with an existing legacy default language", () => {
    const preparation = prepareV3SurveyPatchInput(createLegacyLanguageSurvey("gu"), {
      metadata: {
        title: { gu: "Legacy Gujarati survey" },
      },
    });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) {
      throw new Error("Expected patch preparation to succeed");
    }
    expect(preparation.document.defaultLanguage).toBe("gu");
    expect(preparation.document.metadata).toMatchObject({
      title: { default: "Legacy Gujarati survey" },
    });
    expect(preparation.languageRequests).toEqual([{ code: "gu", default: true, enabled: true }]);
  });

  test("allows patch languages to keep an existing legacy code but not introduce a new one", () => {
    const legacyPreparation = prepareV3SurveyPatchInput(createLegacyLanguageSurvey("gu"), {
      languages: [{ code: "gu", default: true, enabled: true }],
    });

    expect(legacyPreparation.ok).toBe(true);

    const canonicalPreparation = prepareV3SurveyPatchInput(survey, {
      languages: [{ code: "gu", enabled: true }],
    });

    expect(canonicalPreparation.ok).toBe(false);
    if (!canonicalPreparation.ok) {
      expect(canonicalPreparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "languages.0.code",
            code: "invalid_locale",
          }),
        ])
      );
    }
  });

  test("still rejects undeclared canonical locale keys in patch translatable fields", () => {
    const preparation = prepareV3SurveyPatchInput(createLegacyLanguageSurvey("gu"), {
      metadata: {
        title: { gu: "Legacy Gujarati survey", "de-DE": "Legacy survey" },
      },
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "metadata.title.de-DE",
            code: "unsupported_locale",
          }),
        ])
      );
    }
  });

  test("rejects non-draft element id changes on non-draft surveys", () => {
    const preparation = prepareV3SurveyPatchInput(
      {
        ...survey,
        status: "inProgress",
      },
      {
        blocks: [
          {
            ...rawCreateBody.blocks[0],
            elements: [
              {
                ...rawCreateBody.blocks[0].elements[0],
                id: "renamed_satisfaction",
              },
            ],
          },
        ],
      }
    );

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "blocks.0.elements.0.id",
            reason: expect.stringContaining("cannot be changed"),
            code: "immutable_identifier",
            identifier: "satisfaction",
            referenceType: "element",
          }),
        ])
      );
    }
  });

  test("accepts its own GET output unchanged — the round trip (ENG-3069)", () => {
    // The regression this whole change exists for: fetch a survey, send it straight back, and the
    // eight server-owned fields GET emits used to produce a 400 naming fields the caller never chose.
    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY);

    const preparation = prepareV3SurveyPatchInput(survey, JSON.parse(JSON.stringify(resource)), {
      reportedVisibility: resource,
    });

    expect(preparation.ok).toBe(true);
  });

  test("round-trips a workspace language alias, and rejects a changed one as read-only", () => {
    // GET emits `languages[].alias` only when the workspace language has one; the default fixture has
    // none, so without this the strip-and-compare in prepare never runs.
    const withAlias = {
      ...survey,
      languages: survey.languages.map((entry) =>
        entry.language.code === "de-DE"
          ? { ...entry, language: { ...entry.language, alias: "German" } }
          : entry
      ),
    };
    const resource = JSON.parse(JSON.stringify(serializeV3SurveyResource(withAlias, TEST_VISIBILITY)));

    expect(prepareV3SurveyPatchInput(withAlias, resource, { reportedVisibility: resource }).ok).toBe(true);

    const german = (resource.languages as { code: string }[]).findIndex(
      (language) => language.code === "de-DE"
    );
    resource.languages[german].alias = "Deutsch";
    const changed = prepareV3SurveyPatchInput(withAlias, resource);

    expect(changed.ok).toBe(false);
    if (!changed.ok) {
      expect(changed.validation.invalidParams).toEqual([
        expect.objectContaining({
          name: `languages.${german}.alias`,
          code: "read_only_field",
          identifier: "Deutsch",
        }),
      ]);
    }
  });

  test("surfaces a round-tripped updatedAt as the write precondition, without comparing it", () => {
    const stale = "2020-01-01T00:00:00.000Z";

    const preparation = prepareV3SurveyPatchInput(survey, { name: "Renamed", updatedAt: stale });

    expect(preparation.ok).toBe(true);
    if (preparation.ok) {
      // Not an error here: staleness is enforced by the compare-and-set at the write.
      expect(preparation.precondition).toEqual({ expectedUpdatedAt: new Date(stale) });
    }
  });

  test("rejects an updatedAt that is not a date-time", () => {
    const preparation = prepareV3SurveyPatchInput(survey, { name: "Renamed", updatedAt: "yesterday" });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "updatedAt", code: "read_only_field" }),
      ]);
    }
  });

  test("a survey that already contains a forward recall stays patchable (ENG-3070 class)", () => {
    // Regression: building the current document must not enforce the ordering rule. Judging the
    // stored survey there made an unrelated { name } patch fail with the survey's own violations —
    // exactly the bricking this rule was designed not to cause. Caught by the real-Postgres smoke.
    const withForwardRecall = {
      ...survey,
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { default: "Hi #recall:later_q/fallback:x#", "de-DE": "Hallo" },
              required: true,
            },
          ],
        },
        {
          id: "clbk9999999999999999999999",
          name: "Later Block",
          elements: [
            {
              id: "later_q",
              type: "openText",
              headline: { default: "Later", "de-DE": "Spaeter" },
              required: false,
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const preparation = prepareV3SurveyPatchInput(withForwardRecall, { name: "Renamed" });

    expect(preparation.ok).toBe(true);
  });

  const forwardRecallPatch = {
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "satisfaction",
            type: "openText",
            headline: {
              "en-US": "Hi #recall:later_q/fallback:x#",
              "de-DE": "Hallo #recall:later_q/fallback:x#",
            },
            required: true,
          },
        ],
      },
      {
        id: "clbk9999999999999999999999",
        name: "Later Block",
        elements: [
          {
            id: "later_q",
            type: "openText",
            headline: { "en-US": "Later", "de-DE": "Spaeter" },
            required: false,
          },
        ],
      },
    ],
  };

  test("but a patch that introduces a new forward recall is rejected", () => {
    const preparation = prepareV3SurveyPatchInput(survey, forwardRecallPatch);

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "misordered_reference" })])
      );
    }
  });

  test("create does not reject a forward recall — deliberately not a breaking change here", () => {
    // Turning the ordering rule on for create would reject payloads that succeed today. That needs a
    // version bump and a release note, which is its own change. Guards the decision so a future edit
    // to the default policy cannot make create breaking by accident.
    const preparation = prepareV3SurveyCreateInput({
      workspaceId,
      name: "Forward recall on create",
      blocks: [
        {
          id: "clbk1111111111111111111111",
          name: "A",
          elements: [
            {
              id: "q1",
              type: "openText",
              headline: { "en-US": "Hi #recall:q2/fallback:x#" },
              required: false,
            },
          ],
        },
        {
          id: "clbk2222222222222222222222",
          name: "B",
          elements: [{ id: "q2", type: "openText", headline: { "en-US": "Two" }, required: false }],
        },
      ],
    });

    expect(preparation.ok).toBe(true);
  });
});

describe("prepareV3SurveyPatchInput with cyclic block logic (ENG-3946)", () => {
  type TKey = "rate" | "why" | "pick";
  const ids: Record<TKey, string> = {
    rate: "clbkrate000000000000000000",
    why: "clbkwhy0000000000000000000",
    pick: "clbkpick000000000000000000",
  };
  const names: Record<TKey, string> = { rate: "Rate", why: "Why", pick: "Pick" };

  const jumpLogic = (from: TKey, to: TKey) => ({
    id: `cllogic${from}${to}`.padEnd(26, "0"),
    conditions: {
      id: `clgroup${from}${to}`.padEnd(26, "0"),
      connector: "and",
      conditions: [
        {
          id: `clcond${from}${to}`.padEnd(26, "0"),
          leftOperand: { type: "element", value: `q_${from}` },
          operator: "isSubmitted",
        },
      ],
    },
    actions: [{ id: `clact${from}${to}`.padEnd(26, "0"), objective: "jumpToBlock", target: ids[to] }],
  });

  // `Rate` jumps to `Pick` unless told otherwise. Stored as Rate → Why → Pick that is a plain skip; move
  // `Rate` after `Pick` and the jump points back at a block whose next step is `Rate` again — a loop.
  const buildBlocks = (
    localeKey: "default" | "en-US",
    order: TKey[],
    jumps: Partial<Record<TKey, TKey>> = { rate: "pick" }
  ) =>
    order.map((key) => {
      const target = jumps[key];
      return {
        id: ids[key],
        name: names[key],
        elements: [
          {
            id: `q_${key}`,
            type: "openText",
            headline: { [localeKey]: names[key], "de-DE": `${names[key]} (de)` },
            required: false,
          },
        ],
        ...(target ? { logic: [jumpLogic(key, target)] } : {}),
      };
    });

  const storedSurvey = (order: TKey[], jumps?: Partial<Record<TKey, TKey>>) =>
    ({ ...survey, blocks: buildBlocks("default", order, jumps) }) as unknown as TSurvey;

  const loopParam = (index: number, key: TKey) => ({
    name: `blocks.${String(index)}.logic`,
    reason: `Conditional Logic: Cyclic logic detected in block ${String(index + 1)} (${names[key]}).`,
  });

  test("rejects a reorder that turns a forward jump into a loop, naming only the blocks on it", () => {
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["rate", "why", "pick"]), {
      blocks: buildBlocks("en-US", ["why", "pick", "rate"]),
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.origin).toBe("request");
      // `Why` only leads into the loop, so it is not reported.
      expect(preparation.validation.invalidParams).toEqual([loopParam(1, "pick"), loopParam(2, "rate")]);
    }
  });

  test("keeps a survey that already loops patchable, and accepts the patch that breaks the loop", () => {
    const looping = storedSurvey(["why", "pick", "rate"]);

    expect(prepareV3SurveyPatchInput(looping, { name: "Renamed" }).ok).toBe(true);
    expect(
      prepareV3SurveyPatchInput(looping, { blocks: buildBlocks("en-US", ["rate", "why", "pick"]) }).ok
    ).toBe(true);
  });

  test("accepts moving a block in front of an existing loop — it leads in, it is not on it", () => {
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["pick", "rate", "why"]), {
      blocks: buildBlocks("en-US", ["why", "pick", "rate"]),
    });

    expect(preparation.ok).toBe(true);
  });

  test("rejects a new loop between blocks that already loop", () => {
    // Pick → Why → Rate → Pick already loops; a Pick → Rate jump is a second loop over the same blocks.
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["pick", "why", "rate"]), {
      blocks: buildBlocks("en-US", ["pick", "why", "rate"], { rate: "pick", pick: "rate" }),
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual([loopParam(0, "pick")]);
    }
  });
});

describe("prepareV3SurveyPatchInput with a semantically invalid stored survey", () => {
  // ENG-3070 / ENG-3975. The stored survey parses fine but fails the semantic pass: `de-DE` is
  // configured and the headline has no German. A patch that leaves that issue as it was is accepted,
  // one that adds a new issue is refused, and one that repairs it is accepted.
  const storedInvalidSurvey = {
    ...survey,
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "satisfaction",
            type: "openText",
            headline: { "en-US": "What should we improve?" },
            required: true,
          },
        ],
      },
    ],
  } as unknown as TSurvey;

  test("accepts a rename that leaves the pre-existing issue as it was", () => {
    // ENG-3975: refusing this blocked the survey list's Rename on any survey with a stored issue.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, { name: "Renamed" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.name).toBe("Renamed");
    expect(result.document.blocks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "clbk1234567890123456789012" })])
    );
  });

  test("blames the request when it adds a new problem beside a pre-existing one", () => {
    // The rule is "one new issue makes the whole response the caller's". Every other request-blamed case
    // starts from a stored survey that validates clean and never reaches that comparison.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      endings: [{ id: "clend12345678901234567890", type: "endScreen", headline: { "en-US": "Bye" } }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "blocks.0.elements.0.headline" }),
        expect.objectContaining({ name: "endings.0.headline" }),
      ])
    );
  });

  describe("when the patch only moves the item that carries the stored issue (ENG-2586)", () => {
    const welcomeEnding = {
      id: "clend00000000000000000000",
      type: "endScreen",
      headline: { "en-US": "Thanks", "de-DE": "Danke" },
    };
    // Missing its German headline: a stored issue at `endings.1.headline`.
    const untranslatedEnding = {
      id: "clend11111111111111111111",
      type: "endScreen",
      headline: { "en-US": "Bye" },
    };
    const translatedBlock = {
      id: "clbk0000000000000000000000",
      name: "Intro",
      buttonLabel: { "en-US": "Next", "de-DE": "Weiter" },
      elements: [
        {
          id: "intro",
          type: "openText",
          headline: { "en-US": "Intro", "de-DE": "Einleitung" },
          required: false,
        },
      ],
    };
    const storedWithEndings = {
      ...storedInvalidSurvey,
      endings: [welcomeEnding, untranslatedEnding],
    } as unknown as TSurvey;

    test("accepts removing an earlier ending, which shifts the stored issue's index", () => {
      const result = prepareV3SurveyPatchInput(storedWithEndings, { endings: [untranslatedEnding] });

      expect(result.ok).toBe(true);
    });

    test("refuses a different ending landing on the old index with the same problem", () => {
      const result = prepareV3SurveyPatchInput(storedWithEndings, {
        endings: [welcomeEnding, { ...untranslatedEnding, id: "clend22222222222222222222" }],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.origin).toBe("request");
      expect(result.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "endings.1.headline" })])
      );
    });

    test("refuses a new copy of an id the stored survey already duplicates", () => {
      // Every copy of a duplicated id shares one location key, so each stored occurrence may excuse at
      // most one patched one.
      const storedDuplicated = {
        ...storedInvalidSurvey,
        endings: [welcomeEnding, welcomeEnding],
      } as unknown as TSurvey;

      const result = prepareV3SurveyPatchInput(storedDuplicated, {
        endings: [welcomeEnding, welcomeEnding, welcomeEnding],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.origin).toBe("request");
      expect(result.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "duplicate_identifier" })])
      );
    });

    describe("with duplicated choice ids, which the patch path does not refuse", () => {
      const choiceBlock = (labels: Record<string, string>[]) => ({
        id: "clbk3333333333333333333333",
        name: "Choices",
        elements: [
          {
            id: "pick",
            type: "multipleChoiceSingle",
            headline: { "en-US": "Pick", "de-DE": "Wähle" },
            required: false,
            choices: [
              { id: "other", label: { "en-US": "No", "de-DE": "Nein" } },
              ...labels.map((label) => ({ id: "dup", label })),
            ],
          },
        ],
      });
      const untranslated = { "en-US": "Yes" };
      const storedWithChoice = {
        ...storedInvalidSurvey,
        blocks: [
          ...(storedInvalidSurvey as unknown as { blocks: unknown[] }).blocks,
          choiceBlock([untranslated]),
        ],
      } as unknown as TSurvey;

      test("refuses new copies of a stored choice issue beyond the one stored", () => {
        const stored = storedWithChoice as unknown as { blocks: unknown[] };
        const result = prepareV3SurveyPatchInput(storedWithChoice, {
          blocks: [stored.blocks[0], choiceBlock([untranslated, untranslated, untranslated])],
        });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.origin).toBe("request");
      });
    });

    describe("on a block field", () => {
      // Missing its German button label: a stored issue on the block itself, not on an element.
      const untranslatedBlock = {
        id: "clbk1111111111111111111111",
        name: "Outro",
        buttonLabel: { "en-US": "Next" },
        elements: [
          {
            id: "outro",
            type: "openText",
            headline: { "en-US": "Outro", "de-DE": "Schluss" },
            required: false,
          },
        ],
      };
      const storedWithBlocks = {
        ...storedInvalidSurvey,
        blocks: [translatedBlock, untranslatedBlock],
      } as unknown as TSurvey;

      test("the stored survey reports the block-level issue", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, { status: "inProgress" });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.validation.invalidParams).toEqual(
          expect.arrayContaining([expect.objectContaining({ name: "blocks.1.buttonLabel" })])
        );
      });

      test("accepts removing an earlier block, which shifts the stored issue's index", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, { blocks: [untranslatedBlock] });

        expect(result.ok).toBe(true);
      });

      test("refuses a different block landing on the old index with the same problem", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, {
          blocks: [
            translatedBlock,
            {
              ...untranslatedBlock,
              id: "clbk2222222222222222222222",
              elements: [{ ...untranslatedBlock.elements[0], id: "outro2" }],
            },
          ],
        });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.origin).toBe("request");
        expect(result.validation.invalidParams).toEqual(
          expect.arrayContaining([expect.objectContaining({ name: "blocks.1.buttonLabel" })])
        );
      });
    });

    test("accepts inserting a block before the element that carries the stored issue", () => {
      const stored = storedInvalidSurvey as unknown as { blocks: unknown[] };
      const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
        blocks: [translatedBlock, ...stored.blocks],
      });

      expect(result.ok).toBe(true);
    });
  });

  test("refuses to publish a draft whose enabled language has blank text (ENG-7037)", () => {
    const blankGerman = {
      ...storedInvalidSurvey,
      blocks: [
        {
          ...(storedInvalidSurvey.blocks[0] as object),
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "What should we improve?", "de-DE": "" },
              required: true,
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const result = prepareV3SurveyPatchInput(blankGerman, { status: "inProgress" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline",
          code: "missing_translation",
          identifier: "de-DE",
        }),
      ])
    );
  });

  test("accepts a patch that repairs the offending field", () => {
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
              required: true,
            },
          ],
        },
      ],
    });

    // The whole point of the restructure: sending corrected values has to actually work. Judging the
    // stored document on its own makes this impossible, because the patch is never reached.
    expect(result.ok).toBe(true);
  });

  test("refuses replacing the offending element with another that has the same issue", () => {
    // Same path, code and identifier as the stored issue, but a different value: a new problem, not
    // the old one left alone.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "How satisfied are you?" },
              required: true,
            },
          ],
        },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "blocks.0.elements.0.headline" })])
    );
  });

  test("refuses publishing a draft that still has the issue", () => {
    // The editor checks a draft in full before it goes live; leniency for untouched issues must not
    // become a way around that.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, { status: "inProgress" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("storedSurvey");
  });

  test("accepts a status change on a survey that is already live", () => {
    const result = prepareV3SurveyPatchInput(
      { ...storedInvalidSurvey, status: "inProgress" },
      {
        status: "paused",
      }
    );

    expect(result.ok).toBe(true);
  });
});

describe("prepareV3SurveyPatchInput with stored media that fails the media check", () => {
  // ENG-3975: an extension-less image URL saved before the check existed.
  const blockWithImage = (imageUrl: string) => ({
    id: "clbk1234567890123456789012",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText",
        headline: { "en-US": "What should we improve?" },
        required: true,
        imageUrl,
      },
    ],
  });
  const storedBadMediaSurvey = {
    ...survey,
    languages: survey.languages.filter((language) => language.default),
    blocks: [blockWithImage("https://example.com/picture")],
  } as unknown as TSurvey;

  test("accepts a rename that leaves the media untouched", () => {
    expect(prepareV3SurveyPatchInput(storedBadMediaSurvey, { name: "Renamed" }).ok).toBe(true);
  });

  test("refuses a patch that swaps in another invalid media URL", () => {
    const result = prepareV3SurveyPatchInput(storedBadMediaSurvey, {
      blocks: [blockWithImage("https://example.com/other-picture")],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
  });
});

describe("getV3SurveyIntroducedMediaInvalidParams", () => {
  // The write path's own media check (`executeV3SurveyPatch`) compares against the stored survey's
  // internal blocks, not the v3 document — only the URLs have to line up.
  const blocks = (imageUrl: string) =>
    [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [{ id: "q", type: "openText", headline: {}, required: true, imageUrl }],
      },
    ] as unknown as TV3SurveyDocument["blocks"];

  test("reports nothing when every media URL is where it was", () => {
    expect(
      getV3SurveyIntroducedMediaInvalidParams(
        blocks("https://example.com/a"),
        blocks("https://example.com/a")
      )
    ).toEqual([]);
  });

  test("judges the media in full once a URL changed", () => {
    expect(
      getV3SurveyIntroducedMediaInvalidParams(
        blocks("https://example.com/b"),
        blocks("https://example.com/a")
      )
    ).toEqual([expect.objectContaining({ name: "blocks" })]);
  });
});

describe("prepareV3SurveyPatchInput failure attribution for cross-key breakage", () => {
  // The symmetric case to the language patch below, and the one the path-prefix heuristic got wrong.
  // Reference validation walks the whole merged document, so a request that submits only `blocks` —
  // which is *every* call to the two block endpoints, since they synthesize `{ blocks }` — can break
  // a recall living under `endings` and have it reported there. Attributing that to the stored survey
  // told the caller its request "was not evaluated" and to "repair them in the editor", about a survey
  // that was valid until that very call. ENG-3070's own failure mode, pointed the other way.
  const surveyRecalledFromEnding = {
    ...survey,
    endings: [
      {
        id: "clend1234567890123456789",
        type: "endScreen",
        headline: { "en-US": "Thanks #recall:satisfaction/fallback:there#" },
      },
    ],
  } as unknown as TSurvey;

  test("blames the request when a blocks-only patch orphans a recall under endings", () => {
    const result = prepareV3SurveyPatchInput(surveyRecalledFromEnding, {
      blocks: [
        {
          id: "clbk1234567890123456789099",
          name: "Replacement Block",
          elements: [
            {
              id: "clel1234567890123456789099",
              type: "openText",
              headline: { "en-US": "A different question" },
              required: false,
            },
          ],
        },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The problem is reported under `endings`, a key the request never sent — and it is still the
    // request's fault, because the stored survey validates clean.
    expect(result.validation.invalidParams.some((param) => param.name.startsWith("endings."))).toBe(true);
    expect(result.origin).toBe("request");
  });

  test("accepts a patch when the same problem pre-dates the request", () => {
    // Same shape, but the recall is already dangling before anything is patched. A patch that neither
    // repairs nor worsens it is accepted (ENG-3975).
    const alreadyBroken = {
      ...survey,
      endings: [
        {
          id: "clend1234567890123456789",
          type: "endScreen",
          headline: { "en-US": "Thanks #recall:neverexisted/fallback:there#" },
        },
      ],
    } as unknown as TSurvey;

    const result = prepareV3SurveyPatchInput(alreadyBroken, { name: "Renamed" });

    expect(result.ok).toBe(true);
  });
});

describe("prepareV3SurveyPatchInput failure attribution for language patches", () => {
  // A `languages` patch reaches every translatable map in the document, so adding a locale reports
  // `missing_translation` under `blocks` — a key the caller never sent. Attributing that to the
  // stored survey would tell the caller to repair a survey that was fine until this request.
  test("blames the request when a language-only patch adds an untranslated locale", () => {
    const result = prepareV3SurveyPatchInput(survey, {
      languages: [{ code: "en-US", default: true }, { code: "de-DE" }, { code: "fr-FR" }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.validation.invalidParams.some((param) => param.name.startsWith("blocks."))).toBe(true);
    expect(result.origin).toBe("request");
  });
});

/**
 * The delta in `getIntroducedIssues` compares `invalidParamSignature` — `<path>\0<code>\0<recallId>` —
 * against the stored survey's own findings. The `introduced` precedence filter it is paired with keys
 * on `violation.key`, which is `recall|<scopeKey>|<recallId>`: a *scope*, not a path. Two different
 * lenses, so a violation the request genuinely introduced can carry the same signature as a stored one
 * while having a different scope — put a different element at the index the old one occupied, recalling
 * the same target, and the paths coincide.
 *
 * Validating the stored document under `enforce` put those stored precedence findings into the
 * pre-existing set, and the new violation matched one, so the caller was told its own edit was a
 * pre-existing problem with the survey — ENG-3070's misattribution through a side door.
 */
describe("patch attribution when a new violation lands on an old one's path", () => {
  const block = (blockId: string, elementId: string, headline: Record<string, string>) => ({
    id: blockId,
    name: "Block",
    elements: [{ id: elementId, type: "openText", headline, required: false }],
  });

  const RECALL = { "en-US": "See #recall:targetq/fallback:x#", "de-DE": "Siehe #recall:targetq/fallback:x#" };
  const PLAIN = { "en-US": "Target", "de-DE": "Ziel" };

  // `alphaq` recalls an element in a later block: a precedence violation the stored survey already has.
  const storedSurvey = {
    ...survey,
    blocks: [
      block("clbkmis0000000000000001", "alphaq", RECALL),
      block("clbkmis0000000000000002", "targetq", PLAIN),
    ],
  } as unknown as TSurvey;

  test("blames the request for a violation it introduced at that path, not the stored survey", () => {
    // Same position, same recall target, different element — so the signature collides with the stored
    // finding while the scope does not.
    const result = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        block("clbkmis0000000000000001", "betaq", RECALL),
        block("clbkmis0000000000000002", "targetq", PLAIN),
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
  });
});

describe("visibility fields on PATCH (ENG-3282)", () => {
  const reported = serializeV3SurveyResource(survey, TEST_VISIBILITY);

  test("drops an exact echo of this caller's GET values", () => {
    const body = {
      name: "Renamed",
      visibility: reported.visibility,
      owner: reported.owner,
      access: reported.access,
    };

    expect(prepareV3SurveyPatchInput(survey, body, { reportedVisibility: reported }).ok).toBe(true);
  });

  test("refuses a changed visibility as an unsupported field — it changes only through POST …/visibility", () => {
    const preparation = prepareV3SurveyPatchInput(
      survey,
      { name: "Renamed", visibility: "restricted" },
      { reportedVisibility: reported }
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "unsupported_field" })])
    );
  });
});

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

describe("v3 survey date elements", () => {
  const dateBlock = (format: string) => ({
    id: "clbk1234567890123456789012",
    name: "Main Block",
    elements: [
      {
        id: "birthday",
        type: "date",
        headline: { "en-US": "Birthday", "de-DE": "Geburtstag" },
        required: true,
        code: "birthday",
        format,
      },
    ],
  });

  const stored: TSurvey = {
    ...survey,
    status: "draft",
    blocks: ZV3CreateSurveyBody.parse({ ...rawCreateBody, blocks: [dateBlock("M-d-y")] }).blocks,
  };

  test("preserves a date element's dropdowns display type on create", () => {
    const block = dateBlock("M-d-y");
    const date = { ...block.elements[0], displayType: "dropdowns" };
    const create = prepareV3SurveyCreateInput({ ...rawCreateBody, blocks: [{ ...block, elements: [date] }] });

    expect(create).toMatchObject({
      ok: true,
      document: { blocks: [{ elements: [{ displayType: "dropdowns" }] }] },
    });
  });

  test("accepts the unchanged GET blocks of a dropdowns date on PATCH", () => {
    const [block] = stored.blocks;
    const date = ZSurveyDateElement.parse({ ...block.elements[0], displayType: "dropdowns" });
    const withDropdowns = { ...stored, blocks: [{ ...block, elements: [date] }] };
    const { blocks } = serializeV3SurveyResource(withDropdowns, TEST_VISIBILITY);
    expect(blocks).toMatchObject([{ elements: [{ displayType: "dropdowns" }] }]);

    const patch = prepareV3SurveyPatchInput(withDropdowns, { blocks });
    expect(patch).toMatchObject({ ok: true, document: { blocks: withDropdowns.blocks } });
  });

  test("refuses a new order once the survey has responses, even as a draft", () => {
    const preparation = prepareV3SurveyPatchInput(
      stored,
      { blocks: [dateBlock("d-M-y")] },
      { hasResponses: true }
    );

    expect(preparation.ok ? null : preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        code: "immutable_date_format",
        name: "blocks.0.elements.0.format",
        identifier: "birthday",
      }),
    ]);
  });

  test("lets a survey without responses change the order", () => {
    expect(prepareV3SurveyPatchInput(stored, { blocks: [dateBlock("d-M-y")] }).ok).toBe(true);
  });
});

/**
 * Rules before the first question (ENG-6932, json-shapes.md section 4) on the v3 document: create,
 * patch, validate and GET round-trip `startLogic`, and its refusals carry the exact path.
 */
describe("startLogic on the v3 survey document", () => {
  const endingId = "clend123456789012345678901";
  const hiddenFields = { enabled: true, fieldIds: ["panel_id"] };
  const variables = [{ id: "clvar123456789012345678901", name: "segment", type: "text" as const, value: "" }];
  const surveyWithFields = {
    ...survey,
    endings: [
      {
        id: endingId,
        type: "endScreen",
        headline: { default: "Sorry, not for you", "de-DE": "Leider nicht für Sie" },
      },
    ],
    hiddenFields,
    variables,
    // GET also returns the typed fields (ENG-6930); they describe the same fields as the legacy pair.
    embeddedFields: embeddedFieldsFromLegacyInput({ hiddenFields, variables }),
  } as unknown as TSurvey;

  const screenOut = {
    id: "clrule12345678901234567890",
    conditions: {
      id: "clgrp123456789012345678901",
      connector: "and",
      conditions: [
        {
          id: "clcond12345678901234567890",
          leftOperand: { type: "hiddenField", value: "panel_id" },
          operator: "isNotSet",
        },
      ],
    },
    actions: [{ id: "clact123456789012345678901", objective: "jumpToBlock", target: endingId }],
  };

  const getInvalidParams = (preparation: ReturnType<typeof prepareV3SurveyPatchInput>) =>
    preparation.ok ? [] : preparation.validation.invalidParams;

  test("create accepts start logic, and defaults it to none", () => {
    const withRules = prepareV3SurveyCreateInput({
      ...rawCreateBody,
      endings: [{ id: endingId, type: "endScreen", headline: { "en-US": "Sorry", "de-DE": "Schade" } }],
      hiddenFields: { enabled: true, fieldIds: ["panel_id"] },
      startLogic: [screenOut],
    });
    const withoutRules = prepareV3SurveyCreate(createBody);

    expect(withRules.ok ? withRules.document.startLogic : withRules.validation.invalidParams).toEqual([
      screenOut,
    ]);
    expect(withoutRules.ok && withoutRules.document.startLogic).toEqual([]);
  });

  test("patch replaces it, keeps it when omitted, and clears it with null or []", () => {
    const stored = { ...surveyWithFields, startLogic: [screenOut] } as unknown as TSurvey;

    const kept = prepareV3SurveyPatchInput(stored, { name: "Renamed" });
    const cleared = prepareV3SurveyPatchInput(stored, { startLogic: null });
    const emptied = prepareV3SurveyPatchInput(stored, { startLogic: [] });
    const replaced = prepareV3SurveyPatchInput(surveyWithFields, { startLogic: [screenOut] });

    expect(kept.ok && kept.document.startLogic).toEqual([screenOut]);
    expect(cleared.ok && cleared.document.startLogic).toEqual([]);
    expect(emptied.ok && emptied.document.startLogic).toEqual([]);
    expect(replaced.ok && replaced.document.startLogic).toEqual([screenOut]);
  });

  test("GET returns it, [] when the survey has none, and accepts its own output back", () => {
    const stored = { ...surveyWithFields, startLogic: [screenOut] } as unknown as TSurvey;
    const resource = serializeV3SurveyResource(stored, TEST_VISIBILITY);

    expect(resource.startLogic).toEqual([screenOut]);
    expect(serializeV3SurveyResource({ ...survey, startLogic: null }, TEST_VISIBILITY).startLogic).toEqual(
      []
    );

    const roundTrip = prepareV3SurveyPatchInput(stored, JSON.parse(JSON.stringify(resource)), {
      reportedVisibility: resource,
    });
    expect(getInvalidParams(roundTrip)).toEqual([]);
  });

  test("refuses an action other than a jump or a Set value, with the exact path", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        {
          ...screenOut,
          actions: [
            screenOut.actions[0],
            { id: "clact223456789012345678901", objective: "requireAnswer", target: "satisfaction" },
          ],
        },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.actions.1" }),
    ]);
  });

  test("refuses an answer in a condition and names the rule's conditions", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        {
          ...screenOut,
          conditions: {
            ...screenOut.conditions,
            conditions: [
              {
                id: "clcond22345678901234567890",
                leftOperand: { type: "element", value: "satisfaction" },
                operator: "isSubmitted",
              },
            ],
          },
        },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.conditions" }),
    ]);
  });

  test("refuses a jump to a block or ending that does not exist as a dangling reference", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [
        { ...screenOut, actions: [{ ...screenOut.actions[0], target: "clmissing2345678901234567" }] },
      ],
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({
        name: "startLogic.0.actions.0.target",
        code: "dangling_reference",
        identifier: "clmissing2345678901234567",
      }),
    ]);
  });

  test("blames the request when it removes a block start logic still jumps to", () => {
    const secondBlock = {
      id: "clbk2234567890123456789012",
      name: "Second",
      elements: [{ id: "second_q", type: "openText", headline: { default: "More?" }, required: false }],
    };
    const stored = {
      ...surveyWithFields,
      blocks: [...survey.blocks, secondBlock],
      startLogic: [{ ...screenOut, actions: [{ ...screenOut.actions[0], target: secondBlock.id }] }],
    } as unknown as TSurvey;

    const preparation = prepareV3SurveyPatchInput(stored, {
      blocks: JSON.parse(JSON.stringify(serializeV3SurveyResource(survey, TEST_VISIBILITY).blocks)),
    });

    expect(getInvalidParams(preparation)).toEqual([
      expect.objectContaining({ name: "startLogic.0.actions.0.target", code: "dangling_reference" }),
    ]);
  });

  test("rejects unknown keys inside a rule", () => {
    const preparation = prepareV3SurveyPatchInput(surveyWithFields, {
      startLogic: [{ ...screenOut, fallback: endingId }],
    });

    expect(getInvalidParams(preparation)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "startLogic.0.fallback", code: "unsupported_field" }),
      ])
    );
  });
});
describe("typed Embedded Data on the v3 document (ENG-6930)", () => {
  const scoreId = "clvar1234567890123456789012";
  const scoreField = {
    storageKey: scoreId,
    key: null,
    name: "score",
    source: "computed",
    dataType: "number",
    defaultValue: 0,
    locked: false,
  } as const;
  const planField = {
    storageKey: "plan",
    key: null,
    name: "plan",
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: true,
  } as const;

  test("a patch carrying only embeddedFields keeps them, and derives the legacy format from them", () => {
    const preparation = prepareV3SurveyPatchInput(survey, { embeddedFields: [scoreField, planField] });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toEqual([scoreField, planField]);
    expect(preparation.document.variables).toEqual([
      { id: scoreId, name: "score", type: "number", value: 0 },
    ]);
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("a patch carrying only the legacy format carries no embeddedFields, so the stored typing survives", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toBeUndefined();
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("accepts both formats when they describe the same fields", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [scoreField, planField],
      variables: [{ id: scoreId, name: "score", type: "number", value: 0 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(preparation.ok).toBe(true);
  });

  test("refuses both formats when they disagree, naming the paths, as an Embedded Data error", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [scoreField, planField],
      variables: [{ id: scoreId, name: "total", type: "number", value: 0 }],
      hiddenFields: { enabled: true, fieldIds: ["plan", "region"] },
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "variables.0.name",
      "hiddenFields.fieldIds.1",
    ]);
  });

  test("refuses a computed field the legacy variables leave out, at its embeddedFields entry", () => {
    const preparation = prepareV3SurveyPatchInput(survey, { embeddedFields: [scoreField], variables: [] });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["embeddedFields.0"]);
  });

  test("refuses a computed number field whose storage key is not a legacy variable id", () => {
    // A computed number or string field's storageKey is also its legacy variable id, which must be
    // lowercase a–z and 0–9: the schema admits `sales_score`, preparation refuses it (ENG-7264 docs).
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [
          { name: "sales", source: "computed", dataType: "number", storageKey: "sales_score" },
        ],
      })
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["embeddedFields.0"]);
  });

  test("create derives the legacy format from embeddedFields, filling defaults and storage keys", () => {
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [
          { name: "tier", source: "computed" },
          { name: "utm_source", source: "ingested", locked: true },
        ],
      })
    );

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    const [tier, utm] = preparation.document.embeddedFields ?? [];
    expect(tier).toMatchObject({ key: null, name: "tier", dataType: "string", defaultValue: null });
    expect(tier.storageKey).toMatch(/^[a-z0-9]{24,}$/);
    expect(utm).toEqual({
      storageKey: "utm_source",
      key: null,
      name: "utm_source",
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: true,
    });
    expect(preparation.document.variables).toEqual([
      { id: tier.storageKey, name: "tier", type: "text", value: "" },
    ]);
    expect(preparation.document.hiddenFields).toEqual({ enabled: true, fieldIds: ["utm_source"] });
  });

  test("create refuses a disagreeing legacy format too", () => {
    const preparation = prepareV3SurveyCreate(
      ZV3CreateSurveyBody.parse({
        ...rawCreateBody,
        embeddedFields: [planField],
        hiddenFields: { enabled: true, fieldIds: ["region"] },
      })
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "hiddenFields.fieldIds.0",
      "embeddedFields.0",
    ]);
  });

  test("refuses a field the legacy format could not store, at its entry", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [{ ...scoreField, storageKey: "not-a-cuid" }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams[0]?.name).toBe("embeddedFields.0");
  });

  test("refuses two fields at one storage key", () => {
    const preparation = prepareV3SurveyPatchInput(survey, {
      embeddedFields: [planField, { ...planField, name: "plan copy" }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({ name: "embeddedFields.1.storageKey", code: "duplicate_identifier" }),
    ]);
  });
});

describe("embeddedFields schema rules (ENG-6930)", () => {
  const parseCreate = (embeddedFields: unknown[]) =>
    ZV3CreateSurveyBody.safeParse({ ...rawCreateBody, embeddedFields });
  const issuePaths = (result: ReturnType<typeof parseCreate>) =>
    result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));

  test("a computed field takes the types the logic engine computes: text, number, (ENG-6935) date and (ENG-6973) true/false", () => {
    expect(parseCreate([{ name: "due", source: "computed", dataType: "date" }]).success).toBe(true);
    expect(
      parseCreate([{ name: "flag", source: "computed", dataType: "boolean", defaultValue: false }]).success
    ).toBe(true);
    expect(
      issuePaths(parseCreate([{ name: "flag", source: "computed", dataType: "boolean", defaultValue: "no" }]))
    ).toEqual(["embeddedFields.0.defaultValue"]);
  });

  test("an ingested field may be a date, with an ISO default", () => {
    expect(
      parseCreate([{ name: "signup", source: "ingested", dataType: "date", defaultValue: "2026-01-31" }])
        .success
    ).toBe(true);
    expect(
      issuePaths(parseCreate([{ name: "signup", source: "ingested", dataType: "date", defaultValue: 3 }]))
    ).toEqual(["embeddedFields.0.defaultValue"]);
  });

  test("only ingested fields can be locked", () => {
    expect(issuePaths(parseCreate([{ name: "tier", source: "computed", locked: true }]))).toEqual([
      "embeddedFields.0.locked",
    ]);
  });

  test("a local field needs its name and source; a library field needs only its key", () => {
    expect(issuePaths(parseCreate([{ dataType: "string" }]))).toEqual([
      "embeddedFields.0.name",
      "embeddedFields.0.source",
    ]);
    expect(parseCreate([{ key: "plan_tier" }]).success).toBe(true);
  });

  test("rejects an unknown key inside an entry", () => {
    expect(issuePaths(parseCreate([{ name: "tier", source: "computed", id: "x" }]))).toContain(
      "embeddedFields.0.id"
    );
  });

  test("caps the name, the library key and a text default at their boundary", () => {
    const at = (length: number) => "a".repeat(length);
    expect(parseCreate([{ name: at(255), source: "ingested", defaultValue: at(1000) }]).success).toBe(true);
    expect(parseCreate([{ key: at(255) }]).success).toBe(true);
    expect(issuePaths(parseCreate([{ name: at(256), source: "ingested" }]))).toEqual([
      "embeddedFields.0.name",
    ]);
    expect(issuePaths(parseCreate([{ key: at(256) }]))).toEqual(["embeddedFields.0.key"]);
    expect(issuePaths(parseCreate([{ name: "plan", source: "ingested", defaultValue: at(1001) }]))).toEqual([
      "embeddedFields.0.defaultValue",
    ]);
  });

  test("refuses a NULL byte in any text Postgres would store, as a 400 at its path", () => {
    expect(issuePaths(parseCreate([{ name: "pl\u0000an", source: "ingested" }]))).toEqual([
      "embeddedFields.0.name",
    ]);
    expect(issuePaths(parseCreate([{ key: "plan\u0000" }]))).toEqual(["embeddedFields.0.key"]);
    expect(issuePaths(parseCreate([{ name: "plan", source: "ingested", defaultValue: "a\u0000b" }]))).toEqual(
      ["embeddedFields.0.defaultValue"]
    );
  });
});

describe("the shared flow fixture's Embedded Data through v3 (ENG-6930)", () => {
  // Visibility fields are dropped as the route drops an exact echo of them; that is not under test here.
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);

  test("GET returns every field typed, the library link by its key, and its output patches back unchanged", () => {
    expect(resource.embeddedFields).toContainEqual({
      storageKey: SURVEY_FLOW_FIXTURE_IDS.hiddenFields.planTier,
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested",
      dataType: "string",
      defaultValue: "free",
      locked: true,
    });

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toEqual(resource.embeddedFields);
    expect(preparation.document.variables).toEqual(surveyFlowFixture.variables);
    expect(preparation.document.hiddenFields).toEqual(surveyFlowFixture.hiddenFields);
  });

  test("an echo that edits one format and not the other is refused, naming the path", () => {
    const variables = surveyFlowFixture.variables.map((variable) =>
      variable.id === SURVEY_FLOW_FIXTURE_IDS.variables.segment ? { ...variable, name: "audience" } : variable
    );

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { ...resource, variables });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["variables.2.name"]);
  });
});

describe("Set value expressions through v3 (ENG-6935)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);

  test("GET returns the expression trees and the computed date, and its output patches back unchanged", () => {
    const fixtureRules = surveyFlowFixture.blocks.flatMap((block) => block.logic ?? []);
    const resourceRules = (resource.blocks as unknown as typeof surveyFlowFixture.blocks).flatMap(
      (block) => block.logic ?? []
    );
    const scoreStep = (rules: typeof fixtureRules) =>
      rules.find((rule) => rule.id === SURVEY_FLOW_FIXTURE_IDS.setValue.scoreRule);

    expect(scoreStep(resourceRules)).toEqual(scoreStep(fixtureRules));
    expect(resource.embeddedFields).toContainEqual(
      expect.objectContaining({
        storageKey: SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt,
        source: "computed",
        dataType: "date",
      })
    );
    // json-shapes §6: the legacy projection leaves the computed date out.
    expect(resource.variables.map((variable) => variable.id)).not.toContain(
      SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(scoreStep(preparation.document.blocks.flatMap((block) => block.logic ?? []))).toEqual(
      scoreStep(fixtureRules)
    );
  });

  // A patch without `embeddedFields` still reads the stored computed date, which the legacy
  // `variables` cannot carry: the reference check gets the survey's typed rows.
  test("publishing the draft by status alone reads its computed date as declared", () => {
    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  test("a blocks-only edit may add a rule on the computed date", () => {
    const blocks = structuredClone(resource.blocks) as unknown as typeof surveyFlowFixture.blocks;
    blocks[0].logic = [
      ...(blocks[0].logic ?? []),
      {
        id: "cldaterule1234567890123456",
        conditions: {
          id: "cldategroup123456789012345",
          connector: "and",
          conditions: [
            {
              id: "cldatecond1234567890123456",
              leftOperand: { type: "variable", value: SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt },
              operator: "isAfter",
              rightOperand: { type: "static", value: "2026-01-01" },
            },
          ],
        },
        actions: [
          {
            id: "cldateaction12345678901234",
            objective: "jumpToBlock",
            target: SURVEY_FLOW_FIXTURE_IDS.endings.thanks,
          },
        ],
      },
    ];

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { blocks });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  test("an embeddedFields edit dropping the date its rules still use is refused, live too", () => {
    const live = { ...surveyFlowFixture, status: "inProgress" } as TSurvey;
    const embeddedFields = resource.embeddedFields.filter(
      (field) => field.storageKey !== SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );

    const preparation = prepareV3SurveyPatchInput(live, { embeddedFields });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("request");
    expect(preparation.validation.invalidParams.map((param) => param.reason).join("\n")).toContain(
      SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );
  });

  const createWithExpression = (expression: unknown) =>
    prepareV3SurveyCreateInput({
      ...rawCreateBody,
      embeddedFields: [
        { storageKey: "clscore1234567890123456789", name: "score", source: "computed", dataType: "number" },
      ],
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logic: [
            {
              id: "cllog123456789012345678901",
              conditions: { id: "clgrp123456789012345678901", connector: "and", conditions: [] },
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "calculate",
                  variableId: "clscore1234567890123456789",
                  operator: "assign",
                  value: { type: "expression", value: expression },
                },
              ],
            },
          ],
        },
      ],
    });
  const failedNames = (preparation: ReturnType<typeof createWithExpression>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name);
  const valuePath = "blocks.0.logic.0.actions.0.value.value";

  test("create accepts an always-run Set value step", () => {
    expect(
      createWithExpression({
        type: "call",
        fn: "round",
        args: [
          {
            type: "call",
            fn: "divide",
            args: [
              { type: "static", value: 7 },
              { type: "static", value: 2 },
            ],
          },
        ],
      }).ok
    ).toBe(true);
  });

  test("an unknown key on a tree node is refused at its path", () => {
    expect(
      failedNames(
        createWithExpression({
          type: "call",
          fn: "add",
          args: [
            { type: "static", value: 1, note: "x" },
            { type: "static", value: 2 },
          ],
          label: "sum",
        })
      )
    ).toEqual(expect.arrayContaining([`${valuePath}.label`, `${valuePath}.args.0.note`]));
  });

  // ENG-4100's bounded parse checks a union this big branch by branch and reports the branch the value
  // most plausibly belongs to, so the exact path is the parser's choice. What this guards: the request is
  // a 400 at the action's value, never a stack overflow (a 500). The routes also cap nesting at 256 levels
  // before parsing (`array-budget.ts`).
  const actionValuePath = "blocks.0.logic.0.actions.0.value";

  test("a tree thousands of levels deep is a 400 at the action's value, not a 500", () => {
    let tree: unknown = { type: "static", value: 1 };
    for (let level = 0; level < 20_000; level++) tree = { type: "call", fn: "abs", args: [tree] };

    const names = failedNames(createWithExpression(tree));
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith(actionValuePath))).toBe(true);
  });

  test("a wide tree hiding a deep tail past the node limit is a 400 at the action's value, not a 500", () => {
    let tail: unknown = { type: "static", value: 1 };
    for (let level = 0; level < 20_000; level++) tail = { type: "call", fn: "abs", args: [tail] };
    // 4 × (1 + 50) shallow nodes before the tail: past the node limit before the walk reaches it.
    const shallow = Array.from({ length: 4 }, () => ({
      type: "call",
      fn: "add",
      args: Array.from({ length: 50 }, () => ({ type: "static", value: 1 })),
    }));

    const names = failedNames(createWithExpression({ type: "call", fn: "add", args: [...shallow, tail] }));
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith(actionValuePath))).toBe(true);
  });

  test("a wrong argument count and text in arithmetic are refused at their paths", () => {
    expect(failedNames(createWithExpression({ type: "call", fn: "abs", args: [] }))).toEqual([
      `${valuePath}.args`,
    ]);
    expect(
      failedNames(
        createWithExpression({
          type: "call",
          fn: "add",
          args: [
            { type: "static", value: 1 },
            { type: "element", value: "satisfaction" },
          ],
        })
      )
    ).toEqual([`${valuePath}.args.1`]);
  });
});

describe("Set value on a true/false field through v3 (ENG-6973)", () => {
  const createWithBooleanStep = (action: Record<string, unknown>) =>
    prepareV3SurveyCreateInput({
      ...rawCreateBody,
      embeddedFields: [
        {
          storageKey: "clqualified123456789012345",
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: false,
        },
        { name: "is_pro", source: "ingested", dataType: "boolean" },
      ],
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logic: [
            {
              id: "cllog123456789012345678901",
              conditions: { id: "clgrp123456789012345678901", connector: "and", conditions: [] },
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "calculate",
                  variableId: "clqualified123456789012345",
                  operator: "assign",
                  ...action,
                },
              ],
            },
          ],
        },
      ],
    });
  const reasons = (preparation: ReturnType<typeof createWithBooleanStep>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.reason);

  test("create accepts True, False and another true/false field", () => {
    expect(reasons(createWithBooleanStep({ value: { type: "static", value: true } }))).toEqual([]);
    expect(reasons(createWithBooleanStep({ value: { type: "static", value: false } }))).toEqual([]);
    expect(reasons(createWithBooleanStep({ value: { type: "hiddenField", value: "is_pro" } }))).toEqual([]);
  });

  // A patch without `embeddedFields` reads the stored computed true/false field, which the legacy
  // `variables` cannot carry, as it reads a computed date.
  test("publishing by status alone reads a stored computed true/false field as declared", () => {
    const qualified = "flowvarqualified00000001";
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.embeddedFields = [
      ...(survey.embeddedFields ?? []),
      {
        field: {
          key: null,
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: qualified },
      },
    ];
    survey.blocks[0].logic = [
      {
        id: "clboolrule1234567890123456",
        conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
        actions: [
          {
            id: "clboolaction12345678901234",
            objective: "calculate",
            variableId: qualified,
            operator: "assign",
            value: { type: "static", value: true },
          },
        ],
      },
    ];

    // The same step before the first question: start rules read the stored field too.
    survey.startLogic = structuredClone(survey.blocks[0].logic);

    const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  // PATCH skips the save's refinement, so the reference validation refuses True or False on a
  // field of another type itself.
  test("a patch refuses True or False on a number field", () => {
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.blocks[0].logic = [
      {
        id: "clboolrule1234567890123456",
        conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
        actions: [
          {
            id: "clboolaction12345678901234",
            objective: "calculate",
            variableId: SURVEY_FLOW_FIXTURE_IDS.variables.score,
            operator: "assign",
            value: { type: "static", value: true },
          },
        ],
      },
    ];

    const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic.0.actions.0.value",
        reason: "Conditional Logic: True or False can only be set on a true/false field",
      }),
    ]);
  });

  test("a patch refuses copying a computed true/false field into a number field", () => {
    const qualified = "flowvarqualified00000001";
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.embeddedFields = [
      ...(survey.embeddedFields ?? []),
      {
        field: {
          key: null,
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: qualified },
      },
    ];
    const copyInto = (value: string) => {
      survey.blocks[0].logic = [
        {
          id: "clboolrule1234567890123456",
          conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
          actions: [
            {
              id: "clboolaction12345678901234",
              objective: "calculate",
              variableId: SURVEY_FLOW_FIXTURE_IDS.variables.score,
              operator: "assign",
              value: { type: "variable", value },
            },
          ],
        },
      ];
      const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });
      return preparation.ok ? [] : preparation.validation.invalidParams;
    };

    expect(copyInto(qualified)).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic.0.actions.0.value",
        reason: "Conditional Logic: A true/false field can only be copied to another true/false field",
      }),
    ]);
    // A number field copied into a number field is unchanged.
    expect(copyInto(SURVEY_FLOW_FIXTURE_IDS.variables.tenureDays)).toEqual([]);
  });

  test("True or False carries only type and value: any other key is refused at its path", () => {
    const preparation = createWithBooleanStep({
      value: { type: "static", value: true, columnId: "c1", note: "x" },
    });

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual(
      expect.arrayContaining([
        "blocks.0.logic.0.actions.0.value.columnId",
        "blocks.0.logic.0.actions.0.value.note",
      ])
    );
  });

  test("create refuses text, another operator and an expression", () => {
    for (const action of [
      { value: { type: "static", value: "true" } },
      { operator: "concat", value: { type: "hiddenField", value: "is_pro" } },
      { value: { type: "expression", value: { type: "static", value: "x" } } },
    ]) {
      expect(reasons(createWithBooleanStep(action)).join("\n")).toContain(
        "A true/false field is set to True"
      );
    }
  });
});

describe("Mark as low quality on the v3 survey document (ENG-6933)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
  const lowQualityRule = { blockIdx: 2, ruleIdx: 1 };

  const withAction = (action: Record<string, unknown>, at: "block" | "start") => {
    const body = structuredClone(resource) as unknown as {
      blocks: { logic: { actions: unknown[] }[] }[];
      startLogic: { actions: unknown[] }[];
    };
    if (at === "block") body.blocks[lowQualityRule.blockIdx].logic[lowQualityRule.ruleIdx].actions = [action];
    else body.startLogic[0].actions = [action];
    return prepareV3SurveyPatchInput(surveyFlowFixture, body);
  };

  test("GET returns the action, and its output patches back unchanged", () => {
    const blocks = resource.blocks as unknown as { logic: { id: string; actions: unknown[] }[] }[];
    const rule = blocks[lowQualityRule.blockIdx].logic[lowQualityRule.ruleIdx];
    expect(rule.id).toBe(SURVEY_FLOW_FIXTURE_IDS.lowQuality.rule);
    expect(rule.actions).toEqual([
      { id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.action, objective: "markLowQuality" },
      // ENG-7437: the fixture's rule also pre-selects a bundle, which round-trips the same way.
      {
        id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.preselectAction,
        objective: "preselectAnswer",
        target: "bundle",
        value: { type: "choices", choiceIds: ["netflix_prime"] },
      },
    ]);

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
    if (!preparation.ok) return;
    expect(preparation.document.blocks[lowQualityRule.blockIdx].logic).toEqual(
      surveyFlowFixture.blocks[lowQualityRule.blockIdx].logic
    );
  });

  test("takes nothing but its id and objective", () => {
    const preparation = withAction(
      { id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.action, objective: "markLowQuality", target: "x" },
      "block"
    );

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "blocks.2.logic.1.actions.0.target",
    ]);
  });

  test("is accepted before the first question, and patches back unchanged (ENG-6952)", () => {
    const action = { id: "clact923456789012345678901", objective: "markLowQuality" };
    const preparation = withAction(action, "start");

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
    if (!preparation.ok) return;
    expect(preparation.document.startLogic?.[0].actions).toEqual([action]);
  });

  test("takes nothing but its id and objective before the first question either", () => {
    const preparation = withAction(
      { id: "clact923456789012345678901", objective: "markLowQuality", target: "x" },
      "start"
    );

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "startLogic.0.actions.0.target",
    ]);
  });
});

describe("Pre-select answer on the v3 survey document (ENG-7437)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
  // The Heavy users block (index 2) comes before "fav", which is in the Overall block (index 4).
  const rule = { blockIdx: 2, ruleIdx: 1 };

  const withAction = (action: Record<string, unknown>, at: "block" | "start") => {
    const body = structuredClone(resource) as unknown as {
      blocks: { logic: { actions: unknown[] }[] }[];
      startLogic: { actions: unknown[] }[];
    };
    if (at === "block") body.blocks[rule.blockIdx].logic[rule.ruleIdx].actions = [action];
    else body.startLogic[0].actions = [action];
    return prepareV3SurveyPatchInput(surveyFlowFixture, body);
  };
  const preselect = (value: Record<string, unknown>, target = "fav") => ({
    id: "clact923456789012345678901",
    objective: "preselectAnswer",
    target,
    value,
  });
  const invalidNames = (preparation: ReturnType<typeof withAction>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name);

  test("is accepted in a block rule and before the first question, and patches back unchanged", () => {
    const action = preselect({ type: "choices", choiceIds: ["prime"] });

    for (const at of ["block", "start"] as const) {
      const preparation = withAction(action, at);
      expect(invalidNames(preparation)).toEqual([]);
      if (!preparation.ok) return;
      const actions =
        at === "block"
          ? preparation.document.blocks[rule.blockIdx].logic?.[rule.ruleIdx].actions
          : preparation.document.startLogic?.[0].actions;
      expect(actions).toEqual([action]);
    }
  });

  test("refuses keys its value has no use for", () => {
    expect(
      invalidNames(withAction(preselect({ type: "static", value: "x", label: "y" }, "email"), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.value.label"]);
  });

  test("refuses an answer that doesn't fit the question, naming the action's value", () => {
    expect(
      invalidNames(withAction(preselect({ type: "choices", choiceIds: ["netflix", "prime"] }), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.value"]);
    expect(invalidNames(withAction(preselect({ type: "static", value: "lots" }, "hours"), "start"))).toEqual([
      "startLogic.0.actions.0.value",
    ]);
  });

  test("refuses a question in an earlier block and one that doesn't exist, naming the target", () => {
    expect(
      invalidNames(withAction(preselect({ type: "choices", choiceIds: ["netflix"] }, "services"), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.target"]);
    expect(invalidNames(withAction(preselect({ type: "static", value: "x" }, "gone"), "block"))).toEqual([
      "blocks.2.logic.1.actions.0.target",
    ]);
  });

  test("reports a question that doesn't exist as a dangling reference in a start rule too", () => {
    for (const at of ["block", "start"] as const) {
      const preparation = withAction(preselect({ type: "static", value: "x" }, "gone"), at);
      const params = preparation.ok ? [] : preparation.validation.invalidParams;
      expect(params).toEqual([
        expect.objectContaining({
          code: "dangling_reference",
          referenceType: "element",
          identifier: "gone",
          missingId: "gone",
        }),
      ]);
    }
  });
});

describe("Maximum ranked on the v3 survey document (ENG-7428)", () => {
  const rankingBody = (rules: { id: string; type: string; params: Record<string, unknown> }[]) => ({
    ...rawCreateBody,
    languages: [],
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "brands",
            type: "ranking",
            headline: { "en-US": "Rank up to three brands" },
            required: true,
            choices: ["Almarai", "Nadec", "Baladna", "Activia"].map((label, index) => ({
              id: `choice_${String(index)}`,
              label: { "en-US": label },
            })),
            validation: { logic: "and", rules },
          },
        ],
      },
    ],
  });

  test("creates a ranking with Minimum ranked 1 and Maximum ranked 3, and reads them back", () => {
    const rules = [
      { id: "min", type: "minRanked", params: { min: 1 } },
      { id: "max", type: "maxRanked", params: { max: 3 } },
    ];
    const preparation = prepareV3SurveyCreateInput(rankingBody(rules));

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    const element = preparation.document.blocks[0].elements[0] as { validation?: { rules: unknown[] } };
    expect(element.validation?.rules).toEqual(rules);

    const stored = structuredClone(surveyFlowFixture);
    const ranking = stored.blocks
      .flatMap((block) => block.elements)
      .find((candidate) => candidate.id === "brand_rank") as { validation?: unknown };
    ranking.validation = { logic: "and", rules: [{ id: "max", type: "maxRanked", params: { max: 2 } }] };
    const resource = serializeV3SurveyResource(stored, TEST_VISIBILITY);
    const read = (resource.blocks as unknown as TSurvey["blocks"])
      .flatMap((block) => block.elements)
      .find((candidate) => candidate.id === "brand_rank") as { validation?: unknown };
    expect(read.validation).toEqual({
      logic: "and",
      rules: [{ id: "max", type: "maxRanked", params: { max: 2 } }],
    });
  });

  test("a PATCH, the path the block routes and MCP share, refuses Maximum ranked with Rank all", () => {
    const {
      visibility: _visibility,
      owner: _owner,
      access: _access,
      ...resource
    } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
    const blocks = structuredClone(resource.blocks) as unknown as TSurvey["blocks"];
    const blockIndex = blocks.findIndex((block) => block.elements.some((el) => el.id === "brand_rank"));
    const elementIndex = blocks[blockIndex].elements.findIndex((el) => el.id === "brand_rank");
    (blocks[blockIndex].elements[elementIndex] as { validation?: unknown }).validation = {
      logic: "and",
      rules: [
        { id: "all", type: "rankAll", params: {} },
        { id: "max", type: "maxRanked", params: { max: 2 } },
      ],
    };

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { ...resource, blocks });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toContainEqual({
      name: `blocks.${String(blockIndex)}.elements.${String(elementIndex)}.validation.rules.1.params.max`,
      reason: "Maximum options ranked cannot be combined with Rank all options",
    });
  });

  test.each([
    [
      "with Rank all",
      [
        { id: "all", type: "rankAll", params: {} },
        { id: "max", type: "maxRanked", params: { max: 3 } },
      ],
    ],
    [
      "below Minimum ranked",
      [
        { id: "min", type: "minRanked", params: { min: 3 } },
        { id: "max", type: "maxRanked", params: { max: 2 } },
      ],
    ],
    [
      "above the number of options",
      [
        { id: "x", type: "minRanked", params: { min: 1 } },
        { id: "max", type: "maxRanked", params: { max: 5 } },
      ],
    ],
  ])("refuses Maximum ranked %s, naming the rule", (_name, rules) => {
    const preparation = prepareV3SurveyCreateInput(rankingBody(rules));

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toContain(
      "blocks.0.elements.0.validation.rules.1.params.max"
    );
  });
});

describe("prepareV3SurveyPatchInput with CTA button URLs (ENG-2586)", () => {
  const storedCtaSurvey = (buttonUrl: string): TSurvey =>
    ({
      ...survey,
      languages: survey.languages.filter((language) => language.default),
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "cta1",
              type: "cta",
              headline: { default: "Continue" },
              required: false,
              buttonExternal: true,
              buttonUrl,
              ctaButtonLabel: { default: "Open" },
            },
          ],
        },
      ],
    }) as unknown as TSurvey;

  const ctaPatch = (buttonUrl: string) => ({
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "cta1",
            type: "cta",
            headline: { "en-US": "Continue" },
            required: false,
            buttonExternal: true,
            buttonUrl,
            ctaButtonLabel: { "en-US": "Open" },
          },
        ],
      },
    ],
  });

  test.each([
    "https://example.com",
    "http://example.com/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("accepts a patch setting the formatted CTA buttonUrl %s", (buttonUrl) => {
    const preparation = prepareV3SurveyPatchInput(
      storedCtaSurvey("https://example.com"),
      ctaPatch(buttonUrl)
    );

    expect(preparation.ok).toBe(true);
  });

  test.each([
    ["https://google", "URL must be a valid web address, like https://example.com"],
    ["mailto:not-an-email", "mailto: link must include a valid email address"],
    ["tel:call-us", "tel: link must include a valid phone number"],
  ])("refuses a patch introducing a malformed CTA buttonUrl %s", (buttonUrl, reason) => {
    const preparation = prepareV3SurveyPatchInput(
      storedCtaSurvey("https://example.com"),
      ctaPatch(buttonUrl)
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("request");
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl", reason }),
    ]);
  });

  test("still requires a URL when a patch sets buttonExternal without one", () => {
    const { buttonUrl: _buttonUrl, ...withoutUrl } = ctaPatch("https://example.com").blocks[0].elements[0];
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("https://example.com"), {
      blocks: [{ ...ctaPatch("https://example.com").blocks[0], elements: [withoutUrl] }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.buttonUrl",
          reason: "Button URL is required when external button is enabled",
        }),
      ])
    );
  });

  test("accepts a rename that leaves a stored malformed CTA buttonUrl untouched (ENG-3975)", () => {
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("tel:call-us"), { name: "Renamed" });

    expect(preparation.ok).toBe(true);
  });

  describe("when the patch moves the element carrying a stored malformed CTA buttonUrl", () => {
    const openTextBlock = {
      id: "clbk0000000000000000000000",
      name: "Intro Block",
      elements: [{ id: "intro1", type: "openText", headline: { default: "Intro" }, required: false }],
    };
    const storedTwoBlockSurvey = (): TSurvey => {
      const stored = storedCtaSurvey("tel:call-us");
      return { ...stored, blocks: [openTextBlock, ...stored.blocks] } as unknown as TSurvey;
    };
    const patchOpenTextBlock = {
      ...openTextBlock,
      elements: [{ ...openTextBlock.elements[0], headline: { "en-US": "Intro" } }],
    };

    test("accepts a reorder that leaves the URL untouched", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [...ctaPatch("tel:call-us").blocks, patchOpenTextBlock],
      });

      expect(preparation.ok).toBe(true);
    });

    test("accepts removing an earlier block, which shifts the URL's index", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), ctaPatch("tel:call-us"));

      expect(preparation.ok).toBe(true);
    });

    test("still refuses a moved element whose URL the patch changed to another malformed one", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [...ctaPatch("tel:call-them").blocks, patchOpenTextBlock],
      });

      expect(preparation.ok).toBe(false);
      if (preparation.ok) return;
      expect(preparation.origin).toBe("request");
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl" }),
      ]);
    });

    test("still refuses a different element landing on the old index with a malformed URL", () => {
      const [ctaBlock] = ctaPatch("tel:call-us").blocks;
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [patchOpenTextBlock, { ...ctaBlock, elements: [{ ...ctaBlock.elements[0], id: "cta2" }] }],
      });

      expect(preparation.ok).toBe(false);
      if (preparation.ok) return;
      expect(preparation.origin).toBe("request");
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "blocks.1.elements.0.buttonUrl" }),
      ]);
    });
  });

  test("refuses publishing a draft with a stored malformed CTA buttonUrl", () => {
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("tel:call-us"), { status: "inProgress" });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("storedSurvey");
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.0.elements.0.buttonUrl",
        reason: "tel: link must include a valid phone number",
      }),
    ]);
  });
});
