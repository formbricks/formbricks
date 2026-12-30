import { TEST_VISIBILITY, baseSurvey } from "./__mocks__/serializers-fixtures";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { serializeV3SurveyResource } from "./serializers";

const createHindiSurvey = (overrides: Partial<TSurvey> = {}) =>
  ({
    ...baseSurvey,
    languages: [
      {
        default: true,
        enabled: true,
        language: {
          id: "lang_1",
          code: "en-US",
          alias: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      {
        default: false,
        enabled: true,
        language: {
          id: "lang_2",
          code: "hi-IN",
          alias: "hi-in",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    ],
    welcomeCard: {
      enabled: true,
      headline: { default: "Welcome", "hi-IN": "स्वागत है" },
    },
    ...overrides,
  }) as unknown as TSurvey;

describe("serializeV3SurveyResource", () => {
  test("reads the survey's brand kit (ENG-7670)", () => {
    const resource = serializeV3SurveyResource(
      { ...baseSurvey, brandKitId: "clkit00000000000000000001" },
      TEST_VISIBILITY
    );

    expect(resource.brandKitId).toBe("clkit00000000000000000001");
  });

  test("returns an option's earlier texts keyed by language code, the default language's included (ADR 0069)", () => {
    const withEarlier = {
      ...baseSurvey,
      status: "inProgress",
      blocks: [
        {
          id: "block_1",
          name: "Intro",
          elements: [
            {
              id: "rating",
              type: "multipleChoiceSingle",
              headline: { default: "How was it?" },
              required: true,
              choices: [
                {
                  id: "c1",
                  label: { default: "Great", "de-DE": "Super" },
                  earlierLabels: { default: ["Good"], "de-DE": ["Gut"] },
                },
              ],
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(withEarlier, TEST_VISIBILITY) as unknown as {
      blocks: { elements: { choices: Record<string, unknown>[] }[] }[];
    };

    expect(resource.blocks[0].elements[0].choices[0].earlierLabels).toEqual({
      "en-US": ["Good"],
      "de-DE": ["Gut"],
    });
  });

  test("includes distribution and targeting for app surveys", () => {
    const appSurvey = {
      ...baseSurvey,
      type: "app",
      displayOption: "respondMultiple",
      displayPercentage: 25,
      displayLimit: 3,
      recontactDays: 7,
      autoClose: 30,
      keepEndingCardOpen: true,
      autoComplete: 100,
      delay: 5,
      triggers: [{ actionClass: { id: "claa1234567890123456789012", name: "Checkout" } }],
      segment: {
        id: "seg_1",
        // The survey's own private segment: its targeting is its filters.
        isPrivate: true,
        surveys: [baseSurvey.id],
        filters: [
          {
            id: "f1",
            connector: null,
            resource: {
              id: "r1",
              root: { type: "attribute", contactAttributeKey: "plan" },
              qualifier: { operator: "equals" },
              value: "pro",
            },
          },
        ],
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(appSurvey, TEST_VISIBILITY);

    expect(resource.distribution).toEqual({
      displayOption: "respondMultiple",
      displayPercentage: 25,
      displayLimit: 3,
      displayIntervalDays: null,
      recontactDays: 7,
      autoClose: 30,
      keepEndingCardOpen: true,
      autoComplete: 100,
      delay: 5,
      showConditions: null,
      finishLater: null,
      triggers: [{ actionClassId: "claa1234567890123456789012" }],
    });
    expect(resource.targeting).toEqual({
      filters: [
        {
          id: "f1",
          connector: null,
          resource: {
            id: "r1",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ],
    });
  });

  test("names the saved segment of a survey targeted with one, not its filters (ENG-7746)", () => {
    const appSurvey = {
      ...baseSurvey,
      type: "app",
      triggers: [],
      segment: { id: "clsgshared0000000000000001", isPrivate: false, surveys: [baseSurvey.id], filters: [] },
    } as unknown as TSurvey;

    expect(serializeV3SurveyResource(appSurvey, TEST_VISIBILITY).targeting).toEqual({
      segmentId: "clsgshared0000000000000001",
    });
  });

  test("exposes the language settings, mapping unset columns to null", () => {
    expect(
      serializeV3SurveyResource(
        { ...baseSurvey, showLanguageSwitch: true, autoSelectLanguage: true },
        TEST_VISIBILITY
      )
    ).toMatchObject({ showLanguageSwitch: true, autoSelectLanguage: true });
    expect(
      serializeV3SurveyResource(
        { ...baseSurvey, showLanguageSwitch: null, autoSelectLanguage: undefined },
        TEST_VISIBILITY
      )
    ).toMatchObject({ showLanguageSwitch: null, autoSelectLanguage: null });
  });

  test("returns typed embeddedFields next to the legacy format they derive (ENG-6930)", () => {
    const resource = serializeV3SurveyResource(
      {
        ...baseSurvey,
        variables: [{ id: "clnpslink000000000000000001", name: "nps_score", type: "number", value: 0 }],
        hiddenFields: { enabled: true, fieldIds: ["plan"] },
        embeddedFields: [
          {
            field: {
              id: "clnpsscore00000000000000001",
              key: "nps_score",
              name: "NPS score",
              source: "computed",
              dataType: "number",
              defaultValue: 0,
              locked: false,
            },
            link: { storageKey: "clnpslink000000000000000001" },
          },
          {
            field: {
              id: "clplan000000000000000000001",
              key: null,
              name: "plan",
              source: "ingested",
              dataType: "string",
              defaultValue: null,
              locked: true,
            },
            link: { storageKey: "plan" },
          },
        ],
      },
      TEST_VISIBILITY
    );

    // No row ids: a library field is addressed by its key, a local one by its storage key.
    expect(resource.embeddedFields).toEqual([
      {
        storageKey: "clnpslink000000000000000001",
        key: "nps_score",
        name: "NPS score",
        source: "computed",
        dataType: "number",
        defaultValue: 0,
        locked: false,
      },
      {
        storageKey: "plan",
        key: null,
        name: "plan",
        source: "ingested",
        dataType: "string",
        defaultValue: null,
        locked: true,
      },
    ]);
    expect(resource.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
    expect(serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY).embeddedFields).toEqual([]);
  });

  test("omits distribution and targeting for link surveys", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY);

    expect(resource).not.toHaveProperty("distribution");
    expect(resource).not.toHaveProperty("targeting");
  });

  test("returns multilingual fields using emitted survey language codes", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY);

    expect(resource.defaultLanguage).toBe("en-US");
    expect(resource).not.toHaveProperty("language");
    expect(resource.languages).toEqual([
      { code: "en-US", default: true, enabled: true, alias: "en" },
      { code: "de-DE", default: false, enabled: true, alias: "de" },
      { code: "fr-FR", default: false, enabled: false, alias: "fr" },
    ]);
    expect(resource).toMatchObject({
      metadata: {
        cx: "enterprise",
        arbitraryConfig: { default: "preserve-me", mode: "strict" },
        title: {
          "en-US": "Product Feedback",
          "de-DE": "Produktfeedback",
        },
      },
    });
    expect(resource).toMatchObject({
      welcomeCard: {
        headline: {
          "en-US": "Welcome",
          "de-DE": "Willkommen",
          "fr-FR": "Bienvenue",
        },
      },
    });
    expect(resource).toMatchObject({
      blocks: [
        {
          elements: [
            {
              headline: {
                "en-US": "What should we improve?",
                "de-DE": "Was sollen wir verbessern?",
              },
            },
          ],
        },
      ],
    });
  });

  test("does not expose the internal default pseudo-locale for surveys without configured languages", () => {
    const survey = {
      ...baseSurvey,
      languages: [],
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome" },
      },
      blocks: [
        {
          id: "block_1",
          name: "Intro",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { default: "What should we improve?" },
              required: true,
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY);

    expect(resource.defaultLanguage).toBe("en-US");
    expect(resource.languages).toEqual([{ code: "en-US", default: true, enabled: true }]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "en-US": "Welcome" } },
      blocks: [
        {
          elements: [
            {
              headline: { "en-US": "What should we improve?" },
            },
          ],
        },
      ],
    });
  });

  test("filters the implicit default language for surveys without configured languages", () => {
    const survey = {
      ...baseSurvey,
      languages: [],
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["en-US"] });

    expect(resource).not.toHaveProperty("language");
    expect(resource).toMatchObject({ welcomeCard: { headline: { "en-US": "Welcome" } } });
  });

  test("preserves stored locale variants when their keys use non-canonical casing or separators", () => {
    const survey = {
      ...baseSurvey,
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome", de_de: "Willkommen" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY);

    expect(resource).toMatchObject({
      welcomeCard: {
        headline: {
          "en-US": "Welcome",
          "de-DE": "Willkommen",
        },
      },
    });
  });

  test("filters fields for case-insensitive underscore language selectors while preserving maps", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY, { lang: ["DE_de"] });

    expect(resource).not.toHaveProperty("language");
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "de-DE": "Willkommen" } },
      blocks: [
        {
          elements: [
            {
              headline: { "de-DE": "Was sollen wir verbessern?" },
              subheader: { "de-DE": "Tell us more" },
            },
          ],
        },
      ],
    });
  });

  test("filters script-region locale selectors while preserving maps", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        ...baseSurvey.languages,
        {
          default: false,
          enabled: true,
          language: {
            id: "lang_4",
            code: "zh-Hans-CN",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome", zh_hans_cn: "欢迎" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["ZH_hans_cn"] });

    expect(resource).toMatchObject({
      welcomeCard: { headline: { "zh-Hans-CN": "欢迎" } },
    });
  });

  test("filters disabled configured languages for management reads", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY, { lang: ["fr-FR"] });

    expect(resource).toMatchObject({ welcomeCard: { headline: { "fr-FR": "Bienvenue" } } });
  });

  test("filters multiple requested languages while preserving maps", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY, { lang: ["en-US", "de-DE"] });

    expect(resource).not.toHaveProperty("language");
    expect(resource).toMatchObject({
      welcomeCard: {
        headline: {
          "en-US": "Welcome",
          "de-DE": "Willkommen",
        },
      },
      blocks: [
        {
          elements: [
            {
              headline: {
                "en-US": "What should we improve?",
                "de-DE": "Was sollen wir verbessern?",
              },
            },
          ],
        },
      ],
    });
  });

  test("filters fields for configured language aliases", () => {
    const resource = serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY, { lang: ["de"] });

    expect(resource).toMatchObject({
      welcomeCard: { headline: { "de-DE": "Willkommen" } },
      blocks: [
        {
          elements: [
            {
              headline: { "de-DE": "Was sollen wir verbessern?" },
            },
          ],
        },
      ],
    });
  });

  test("filters fields for non-locale configured language aliases", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "en-US",
            alias: "english",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["english"] });

    expect(resource.languages).toEqual([{ code: "en-US", default: true, enabled: true, alias: "english" }]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "en-US": "Welcome" } },
    });
  });

  test("trims configured language aliases and omits blank aliases", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "en-US",
            alias: " english ",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        {
          default: false,
          enabled: true,
          language: {
            id: "lang_2",
            code: "de-DE",
            alias: "   ",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "Welcome", "de-DE": "Willkommen" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["english"] });

    expect(resource.languages).toEqual([
      { code: "en-US", default: true, enabled: true, alias: "english" },
      { code: "de-DE", default: false, enabled: true },
    ]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "en-US": "Welcome" } },
    });
  });

  test("emits canonical language codes and translation keys", () => {
    const survey = createHindiSurvey({
      blocks: [
        {
          id: "block_1",
          name: "Intro",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { default: "What should we improve?", "hi-IN": "हमें क्या सुधारना चाहिए?" },
              required: true,
            },
          ],
        },
      ],
    } as unknown as Partial<TSurvey>);

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["hi-IN"] });

    expect(resource.defaultLanguage).toBe("en-US");
    expect(resource.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "hi-IN", default: false, enabled: true, alias: "hi-in" },
    ]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "hi-IN": "स्वागत है" } },
      blocks: [
        {
          elements: [
            {
              headline: { "hi-IN": "हमें क्या सुधारना चाहिए?" },
            },
          ],
        },
      ],
    });
  });

  test("resolves a survey language by legacy code and alias selectors", () => {
    const survey = createHindiSurvey();

    expect(serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["hi"] })).toMatchObject({
      welcomeCard: { headline: { "hi-IN": "स्वागत है" } },
    });
    expect(serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["hi-in"] })).toMatchObject({
      welcomeCard: { headline: { "hi-IN": "स्वागत है" } },
    });
    expect(serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["HI_in"] })).toMatchObject({
      welcomeCard: { headline: { "hi-IN": "स्वागत है" } },
    });
  });
});
