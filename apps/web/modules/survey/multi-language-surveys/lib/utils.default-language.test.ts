import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { makeLanguageSoleDefault, removeAllTranslations, swapDefaultLanguage } from "./utils";

const createSurvey = (survey: Record<string, unknown>): TSurvey =>
  ({
    welcomeCard: { enabled: false },
    blocks: [],
    endings: [],
    metadata: {},
    ...survey,
  }) as unknown as TSurvey;

describe("multi-language survey utils", () => {
  describe("changing the default language", () => {
    const language = (code: string) => ({
      id: `lang-${code}`,
      code,
      alias: null,
      workspaceId: "ws",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });

    const multiLanguageSurvey = () =>
      createSurvey({
        languages: [
          { language: language("en"), default: true, enabled: true },
          { language: language("de"), default: false, enabled: true },
          { language: language("fr"), default: false, enabled: false },
        ],
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                type: TSurveyElementTypeEnum.OpenText,
                headline: { default: "Hello", de: "Hallo", fr: "Bonjour" },
              },
            ],
          },
        ],
      });

    test("removeAllTranslations strips every non-default language key and keeps the languages list", () => {
      const survey = multiLanguageSurvey();
      const result = removeAllTranslations(survey);

      expect(result.blocks[0].elements[0].headline).toEqual({ default: "Hello" });
      expect(result.languages).toEqual(survey.languages);
      // input is not mutated
      expect(survey.blocks[0].elements[0].headline).toEqual({ default: "Hello", de: "Hallo", fr: "Bonjour" });
    });

    test("removeAllTranslations also strips keys of languages no longer on the survey", () => {
      const survey = createSurvey({
        languages: [
          { language: language("en"), default: true, enabled: true },
          { language: language("de"), default: false, enabled: true },
        ],
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                type: TSurveyElementTypeEnum.OpenText,
                headline: { default: "Hello", de: "Hallo", es: "Hola" },
              },
            ],
          },
        ],
      });

      const result = removeAllTranslations(survey);

      expect(result.blocks[0].elements[0].headline).toEqual({ default: "Hello" });
      expect(result.languages).toEqual(survey.languages);
    });

    test("removeAllTranslations strips metadata title/description but keeps arbitrary metadata", () => {
      const survey = createSurvey({
        languages: [{ language: language("en"), default: true, enabled: true }],
        metadata: {
          title: { default: "Title", de: "Titel" },
          description: { default: "Desc", de: "Beschreibung" },
          arbitraryConfig: { default: "x", mode: "strict" },
        },
      });

      const result = removeAllTranslations(survey);

      expect(result.metadata).toEqual({
        title: { default: "Title" },
        description: { default: "Desc" },
        arbitraryConfig: { default: "x", mode: "strict" },
      });
    });

    describe("swapDefaultLanguage", () => {
      const swappable = () =>
        createSurvey({
          languages: [
            { language: language("en"), default: true, enabled: true },
            { language: language("de"), default: false, enabled: false },
            { language: language("fr"), default: false, enabled: true },
          ],
          metadata: { title: { default: "Title", de: "Titel", fr: "Titre" }, other: { default: "x", k: 1 } },
          blocks: [
            {
              id: "b1",
              buttonLabel: { default: "Next", de: "Weiter", fr: "Suivant" },
              elements: [
                {
                  id: "q1",
                  type: TSurveyElementTypeEnum.MultipleChoiceSingle,
                  headline: { default: "Hello", de: "Hallo", fr: "Bonjour" },
                  subheader: { default: "", de: "", fr: "" },
                  choices: [
                    { id: "c1", label: { default: "Yes", de: "Ja", fr: "Oui" } },
                    { id: "c2", label: { default: "No", de: "Nein", fr: "Non" } },
                  ],
                },
              ],
            },
          ],
        });

      test("moves the new default's text under default and the old default text under its own code", () => {
        const result = swapDefaultLanguage(swappable(), "de");

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [element] = result.survey.blocks[0].elements as unknown as {
          headline: Record<string, string>;
          choices: { label: Record<string, string> }[];
        }[];
        expect(element.headline).toEqual({ default: "Hallo", en: "Hello", fr: "Bonjour" });
        expect(element.choices[0].label).toEqual({ default: "Ja", en: "Yes", fr: "Oui" });
        expect(result.survey.blocks[0].buttonLabel).toEqual({ default: "Weiter", en: "Next", fr: "Suivant" });
        expect(result.survey.metadata?.title).toEqual({ default: "Titel", en: "Title", fr: "Titre" });
      });

      test("does not mutate the survey it is given", () => {
        const original = swappable();
        const before = structuredClone(original);

        expect(swapDefaultLanguage(original, "de").ok).toBe(true);

        expect(original).toEqual(before);
      });

      test("swaps the welcome card and end screens too", () => {
        const survey = swappable();
        Object.assign(survey, {
          welcomeCard: { enabled: true, headline: { default: "Welcome", de: "Willkommen", fr: "Bienvenue" } },
          endings: [
            { id: "e1", type: "endScreen", headline: { default: "Thanks", de: "Danke", fr: "Merci" } },
          ],
        });

        const result = swapDefaultLanguage(survey, "de");

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.survey.welcomeCard.headline).toEqual({
          default: "Willkommen",
          en: "Welcome",
          fr: "Bienvenue",
        });
        expect((result.survey.endings[0] as unknown as { headline: unknown }).headline).toEqual({
          default: "Danke",
          en: "Thanks",
          fr: "Merci",
        });
      });

      test("flips only the default flags, keeps the list order and enables the new default", () => {
        const result = swapDefaultLanguage(swappable(), "de");

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.survey.languages.map((l) => [l.language.code, l.default, l.enabled])).toEqual([
          ["en", false, true],
          ["de", true, true],
          ["fr", false, true],
        ]);
      });

      test("swapping back restores the original survey", () => {
        const original = swappable();
        const swapped = swapDefaultLanguage(original, "de");
        expect(swapped.ok).toBe(true);
        if (!swapped.ok) return;
        const restored = swapDefaultLanguage(swapped.survey, "en");
        expect(restored.ok).toBe(true);
        if (!restored.ok) return;

        // The disabled flag is the one thing a round trip does not give back; texts are identical.
        expect({ ...restored.survey, languages: original.languages }).toEqual(original);
      });

      test("leaves arbitrary metadata and non-translation objects alone", () => {
        const result = swapDefaultLanguage(swappable(), "de");

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect((result.survey.metadata as Record<string, unknown>).other).toEqual({ default: "x", k: 1 });
      });

      test("a text that is empty in both languages stays empty", () => {
        const result = swapDefaultLanguage(swappable(), "de");

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [element] = result.survey.blocks[0].elements as unknown as {
          subheader: Record<string, string>;
        }[];
        expect(element.subheader.default).toBe("");
      });

      test("refuses without touching the survey when the new default lacks a translation", () => {
        const survey = swappable();
        (survey.blocks[0].elements[0] as unknown as { headline: Record<string, string> }).headline.de = " ";
        const before = structuredClone(survey);

        const result = swapDefaultLanguage(survey, "de");

        expect(result).toEqual({ ok: false, reason: "incomplete", missingCount: 1 });
        expect(survey).toEqual(before);
      });

      test("an optional text that was empty in the original default can be swapped back", () => {
        const original = swappable();
        const element = original.blocks[0].elements[0] as unknown as {
          subheader: Record<string, string>;
        };
        element.subheader = { default: "", de: "Hinweis" };

        const swapped = swapDefaultLanguage(original, "de");
        expect(swapped.ok).toBe(true);
        if (!swapped.ok) return;
        const restored = swapDefaultLanguage(swapped.survey, "en");

        expect(restored.ok).toBe(true);
        if (!restored.ok) return;
        const [restoredElement] = restored.survey.blocks[0].elements as unknown as {
          subheader: Record<string, string>;
        }[];
        expect(restoredElement.subheader.default).toBe("");
        expect(restoredElement.subheader.de).toBe("Hinweis");
      });

      test("still refuses a blank required text next to an optional one", () => {
        const survey = swappable();
        const element = survey.blocks[0].elements[0] as unknown as {
          headline: Record<string, string>;
          subheader: Record<string, string>;
        };
        element.subheader = { default: "Hint", de: "" };
        element.headline.de = "";

        expect(swapDefaultLanguage(survey, "de")).toEqual({
          ok: false,
          reason: "incomplete",
          missingCount: 1,
        });
      });

      test("treats an empty rich text as missing", () => {
        const survey = swappable();
        (survey.blocks[0].elements[0] as unknown as { headline: Record<string, string> }).headline.de =
          "<p><br></p>";

        expect(swapDefaultLanguage(survey, "de")).toMatchObject({ ok: false, reason: "incomplete" });
      });

      test("refuses a language that is not on the survey or already the default", () => {
        expect(swapDefaultLanguage(swappable(), "es")).toEqual({ ok: false, reason: "not_on_survey" });
        expect(swapDefaultLanguage(swappable(), "en")).toEqual({ ok: false, reason: "already_default" });
      });
    });

    test("makeLanguageSoleDefault removes all translations and leaves the language as sole default", () => {
      const de = language("de");
      const result = makeLanguageSoleDefault(multiLanguageSurvey(), de);

      expect(result.blocks[0].elements[0].headline).toEqual({ default: "Hello" });
      expect(result.languages).toEqual([{ language: de, default: true, enabled: true }]);
    });

    test("makeLanguageSoleDefault strips the promoted language's own key even when it is not on the survey", () => {
      const es = language("es");
      const survey = createSurvey({
        languages: [{ language: language("en"), default: true, enabled: true }],
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "q1", type: TSurveyElementTypeEnum.OpenText, headline: { default: "Hello", es: "" } },
            ],
          },
        ],
      });

      const result = makeLanguageSoleDefault(survey, es);

      expect(result.blocks[0].elements[0].headline).toEqual({ default: "Hello" });
      expect(result.languages).toEqual([{ language: es, default: true, enabled: true }]);
    });
  });
});
