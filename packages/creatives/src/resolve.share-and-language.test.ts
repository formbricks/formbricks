import { EN_DE, NOW, banner, button, input, language, shownIds } from "./__mocks__/resolve-fixtures";
import { describe, expect, test } from "vitest";
import { type TResolveInput, resolve } from "./resolve";
import type { TFeedbackButtonPayload } from "./types";

describe("resolve", () => {
  describe("share of visitors", () => {
    test("shows the creative to visitors whose roll falls inside the share", () => {
      const half = button({ displayPercentage: 50 });

      expect(shownIds(resolve(input({ creatives: [half], getShareRoll: () => 49.9 })))).toEqual(["button-1"]);
      expect(shownIds(resolve(input({ creatives: [half], getShareRoll: () => 50 })))).toEqual([]);
    });

    test("rolls only for creatives that have a share", () => {
      const rolled: string[] = [];
      resolve(
        input({
          creatives: [button(), button({ id: "half", displayPercentage: 50 })],
          getShareRoll: (creativeId) => {
            rolled.push(creativeId);
            return 0;
          },
        })
      );

      expect(rolled).toEqual(["half"]);
    });
  });

  describe("language", () => {
    const visitor = (explicit: string | null, browser: string[] = []) => ({
      now: NOW,
      language: { explicit, browser },
    });
    const labels = (result: ReturnType<typeof resolve>) =>
      result.creatives.map((view) => (view.type === "feedbackButton" ? view.label : view.message));

    test("shows the texts in the language the site set", () => {
      expect(labels(resolve(input({ page: visitor("de-DE") })))).toEqual(["Feedback geben"]);
    });

    test("shows the default language when the site set none", () => {
      expect(labels(resolve(input({ page: visitor(null) })))).toEqual(["Feedback"]);
      expect(labels(resolve(input()))).toEqual(["Feedback"]);
    });

    test("matches the language the site set by alias or canonical spelling, ignoring case and separators", () => {
      const aliased = button({
        languageMatch: { keys: { ...EN_DE.keys, german: "de-DE" }, bases: EN_DE.bases },
      });

      expect(labels(resolve(input({ creatives: [aliased], page: visitor("German") })))).toEqual([
        "Feedback geben",
      ]);
      expect(labels(resolve(input({ page: visitor("DE_de") })))).toEqual(["Feedback geben"]);
      expect(labels(resolve(input({ page: visitor("de;q=0.8") })))).toEqual(["Feedback geben"]);
    });

    test("matches another tag of the same language on the page, with nothing to load (de-AT reaches de-DE)", () => {
      expect(labels(resolve(input({ page: visitor("de-AT") })))).toEqual(["Feedback geben"]);
    });

    test("keeps Chinese scripts apart: Traditional never reaches Simplified", () => {
      const chinese = button({
        content: { label: { "en-US": "Feedback", "zh-Hans-CN": "反馈" }, icon: null },
        languageMatch: {
          keys: { "en-us": "default", "zh-hans-cn": "zh-Hans-CN", "zh-cn": "zh-Hans-CN" },
          bases: { en: "default", "zh-hans": "zh-Hans-CN" },
        },
      });

      expect(labels(resolve(input({ creatives: [chinese], page: visitor("zh-SG") })))).toEqual(["反馈"]);
      expect(labels(resolve(input({ creatives: [chinese], page: visitor("zh-TW") })))).toEqual(["Feedback"]);
    });

    describe("falls back to the default language instead of hiding the creative", () => {
      test("when the creative lacks the visitor's language", () => {
        expect(labels(resolve(input({ page: visitor("fr-FR") })))).toEqual(["Feedback"]);
      });

      test("when the visitor's language is one the server left out (disabled)", () => {
        const disabled = button({
          languageMatch: { keys: { "en-us": "default" }, bases: { en: "default" } },
        });

        expect(labels(resolve(input({ creatives: [disabled], page: visitor("de-DE") })))).toEqual([
          "Feedback",
        ]);
      });

      test("text by text, when one translation is missing or empty", () => {
        const partlyTranslated = banner({
          languages: [language("en-US", { isDefault: true }), language("de-DE")],
          languageMatch: EN_DE,
          content: {
            message: { "en-US": [{ text: "Down tonight." }], "de-DE": [{ text: " " }] },
            button: { label: { "en-US": "Status", "de-DE": "Statusseite" } },
            dismissible: true,
            accessibleName: { "en-US": "Service notice", "de-DE": "" },
          },
          destination: { type: "link", url: "https://example.com/status" },
        });

        expect(resolve(input({ creatives: [partlyTranslated], page: visitor("de-DE") })).creatives).toEqual([
          expect.objectContaining({
            message: [{ text: "Down tonight." }],
            buttonLabel: "Statusseite",
            accessibleName: "Service notice",
          }),
        ]);
      });

      test("when the payload predates precomputed languages (a state cached before the upgrade)", () => {
        const cached = { ...button(), languageMatch: undefined } as unknown as TFeedbackButtonPayload;

        expect(labels(resolve(input({ creatives: [cached], page: visitor("de-DE") })))).toEqual(["Feedback"]);
      });
    });

    test("uses the browser's languages, in order, only when its survey uses browser language", () => {
      const followsBrowser = button({ autoSelectLanguage: true });
      const browser = ["fr-FR", "de-DE"];

      expect(labels(resolve(input({ creatives: [followsBrowser], page: visitor(null, browser) })))).toEqual([
        "Feedback geben",
      ]);
      expect(labels(resolve(input({ page: visitor(null, browser) })))).toEqual(["Feedback"]);
    });

    test("prefers the language the site set over the browser's", () => {
      const followsBrowser = button({ autoSelectLanguage: true });

      expect(
        labels(resolve(input({ creatives: [followsBrowser], page: visitor("en-US", ["de-DE"]) })))
      ).toEqual(["Feedback"]);
    });

    test("names the banner region and its Dismiss control in the visitor's language", () => {
      const german = banner({
        languages: [language("en-US", { isDefault: true }), language("de-DE")],
        languageMatch: EN_DE,
        content: {
          message: { "en-US": [{ text: "Down tonight." }], "de-DE": [{ text: "Heute Nacht offline." }] },
          button: null,
          dismissible: true,
          accessibleName: null,
        },
        labels: {
          siteNotice: { "en-US": "Site notice", "de-DE": "Website-Hinweis" },
          dismiss: { "en-US": "Dismiss", "de-DE": "Schließen" },
        },
      });

      expect(resolve(input({ creatives: [german], page: visitor("de-DE") })).creatives).toEqual([
        expect.objectContaining({ accessibleName: "Website-Hinweis", dismissLabel: "Schließen" }),
      ]);
      expect(resolve(input({ creatives: [german], page: visitor("fr-FR") })).creatives).toEqual([
        expect.objectContaining({ accessibleName: "Site notice", dismissLabel: "Dismiss" }),
      ]);
    });

    describe("hides a creative whose popup survey the visitor's language would skip", () => {
      const multilingualSurvey = button({ surveyLanguageMatch: EN_DE });

      test("when the survey lacks the language the site set, decided at once", () => {
        expect(shownIds(resolve(input({ creatives: [multilingualSurvey], page: visitor("fr-FR") })))).toEqual(
          []
        );
        expect(shownIds(resolve(input({ creatives: [multilingualSurvey], page: visitor("de-AT") })))).toEqual(
          ["button-1"]
        );
      });

      test("but not when the survey has a single language, which the SDK never skips", () => {
        expect(shownIds(resolve(input({ page: visitor("fr-FR") })))).toEqual(["button-1"]);
      });

      test("but not for the browser's languages, which fall back to the survey's default", () => {
        const followsBrowser = button({ surveyLanguageMatch: EN_DE, autoSelectLanguage: true });

        expect(
          shownIds(resolve(input({ creatives: [followsBrowser], page: visitor(null, ["fr-FR"]) })))
        ).toEqual(["button-1"]);
      });

      test("but not for a link survey, whose link page falls back to its default", () => {
        const linkSurvey = button({
          destination: { type: "survey", surveyId: "s2", opensAs: "newTab", url: "https://app.test/s/s2" },
          surveyLanguageMatch: null,
        });

        expect(
          shownIds(resolve(input({ creatives: [linkSurvey], surveys: [], page: visitor("fr-FR") })))
        ).toEqual(["button-1"]);
      });
    });

    test("opens a link survey in the language the site set, leaving plain links untouched", () => {
      const linkSurvey = button({
        destination: { type: "survey", surveyId: "s2", opensAs: "newTab", url: "https://app.test/s/s2" },
      });
      const link = button({ id: "link", destination: { type: "link", url: "https://example.com/help" } });

      const destinations = (page: TResolveInput["page"]) =>
        resolve(input({ creatives: [linkSurvey, link], page })).creatives.map((view) => view.destination);

      expect(destinations(visitor("fr-FR"))).toEqual([
        { type: "survey", surveyId: "s2", opensAs: "newTab", url: "https://app.test/s/s2?lang=fr-FR" },
        { type: "link", url: "https://example.com/help" },
      ]);
      expect(destinations(visitor(null, ["fr-FR"]))[0]).toEqual(
        expect.objectContaining({ url: "https://app.test/s/s2" })
      );
    });
  });
});
