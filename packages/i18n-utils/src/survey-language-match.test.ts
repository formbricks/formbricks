import { describe, expect, test } from "vitest";
import {
  DEFAULT_SURVEY_LANGUAGE_KEY,
  MAX_BROWSER_LANGUAGE_CANDIDATES,
  type TMatchableSurveyLanguage,
  getContinuedLanguage,
  getLatinAmericanSpanishRequests,
  matchSurveyLanguage,
  resolveSurveyLanguage,
} from "./survey-language-match";

const language = (
  code: string,
  { alias = null as string | null, isDefault = false, enabled = true } = {}
): TMatchableSurveyLanguage => ({ language: { code, alias }, default: isDefault, enabled });

// Italian is the default throughout, so a match on any other row returns that row's stored code.
const withDefault = (...languages: TMatchableSurveyLanguage[]): TMatchableSurveyLanguage[] => [
  language("it-IT", { isDefault: true }),
  ...languages,
];

describe("matchSurveyLanguage — worked examples", () => {
  test.each([
    ["ar", ["ar-SA"], "ar-SA"],
    ["ar", ["ar-EG", "ar-SA"], "ar-EG"],
    ["ar-MA", ["ar-SA", "ar-EG"], "ar-EG"],
    ["ar-SA", ["ar-EG"], "ar-EG"],
    ["ar-SA", ["ar-EG", "ar-SA"], "ar-SA"],
    ["pt", ["pt-BR"], "pt-BR"],
    ["pt-PT", ["pt-BR"], "pt-BR"],
    ["en-GB", ["en-US"], "en-US"],
    ["zh-TW", ["zh-Hans-CN"], null],
    ["zh-TW", ["zh-Hans-CN", "zh-Hant-TW"], "zh-Hant-TW"],
    // ENG-3894: Latin American Spanish prefers es-419 over the es-ES base default.
    ["es-MX", ["es-ES", "es-419"], "es-419"],
    ["es-AR", ["es-419", "es-ES"], "es-419"],
    ["es_co", ["es-ES", "es-419"], "es-419"],
    ["es-US", ["es-ES", "es-419"], "es-419"],
    ["es-MX", ["es-ES"], "es-ES"],
    ["es", ["es-419", "es-ES"], "es-ES"],
    ["es-GQ", ["es-419", "es-ES"], "es-ES"],
    ["es-ES", ["es-419"], "es-419"],
  ])("%s on a survey with %j resolves to %s", (requested, codes, expected) => {
    expect(matchSurveyLanguage(withDefault(...codes.map((code) => language(code))), requested)).toBe(
      expected
    );
  });

  test("de never matches a disabled de-DE", () => {
    expect(matchSurveyLanguage(withDefault(language("de-DE", { enabled: false })), "de")).toBeNull();
  });

  test("de matching the default de-DE returns the default sentinel", () => {
    expect(matchSurveyLanguage([language("de-DE", { isDefault: true }), language("en-US")], "de")).toBe(
      DEFAULT_SURVEY_LANGUAGE_KEY
    );
  });
});

describe("matchSurveyLanguage — tiers", () => {
  test("tier 1 ignores case and treats every underscore as a hyphen", () => {
    const languages = withDefault(language("de-DE"), language("zh-Hant-TW"));
    expect(matchSurveyLanguage(languages, "DE_de")).toBe("de-DE");
    expect(matchSurveyLanguage(languages, "zh_hant_tw")).toBe("zh-Hant-TW");
  });

  test("tier 2 matches an alias case-insensitively", () => {
    expect(matchSurveyLanguage(withDefault(language("pt-BR", { alias: "Brasil" })), "brasil")).toBe("pt-BR");
  });

  test("an exact code beats another row's alias", () => {
    const languages = withDefault(language("sv-SE", { alias: "de-DE" }), language("de-DE"));
    expect(matchSurveyLanguage(languages, "de-DE")).toBe("de-DE");
  });

  test("an alias beats a canonical-equivalent code", () => {
    const languages = withDefault(language("de-DE"), language("de-AT", { alias: "de" }));
    expect(matchSurveyLanguage(languages, "de")).toBe("de-AT");
  });

  test("tier 3 resolves legacy codes in both directions", () => {
    expect(matchSurveyLanguage(withDefault(language("zh-Hans-CN")), "zh-CN")).toBe("zh-Hans-CN");
    // A not-yet-migrated survey still storing a bare code.
    expect(matchSurveyLanguage(withDefault(language("de")), "de-DE")).toBe("de");
  });

  test("tier 3 beats tier 4", () => {
    expect(matchSurveyLanguage(withDefault(language("pt-PT"), language("pt-BR")), "pt")).toBe("pt-BR");
  });

  test("tier 4 falls back to the first same-base language when none is the base default", () => {
    expect(matchSurveyLanguage(withDefault(language("de-CH"), language("de-AT")), "de-LU")).toBe("de-CH");
  });

  test("tier 4 never crosses the Chinese script", () => {
    const chinese = withDefault(language("zh-Hans-CN"), language("zh-Hant-TW"));
    expect(matchSurveyLanguage(chinese, "zh-Hant-HK")).toBe("zh-Hant-TW");
    expect(matchSurveyLanguage(chinese, "zh-HK")).toBe("zh-Hant-TW");
    expect(matchSurveyLanguage(chinese, "zh-SG")).toBe("zh-Hans-CN");
    expect(matchSurveyLanguage(withDefault(language("zh-Hant-TW")), "zh-CN")).toBeNull();
  });

  test("tier 4 skips disabled languages", () => {
    const languages = withDefault(language("ar-EG", { enabled: false }), language("ar-SA"));
    expect(matchSurveyLanguage(languages, "ar-MA")).toBe("ar-SA");
  });

  test("a disabled exact match falls through to an enabled sibling", () => {
    const languages = withDefault(language("de-DE", { enabled: false }), language("de-AT"));
    expect(matchSurveyLanguage(languages, "de-DE")).toBe("de-AT");
  });

  test("the default language matches even when its enabled flag is false", () => {
    expect(matchSurveyLanguage([language("en-US", { isDefault: true, enabled: false })], "en")).toBe(
      DEFAULT_SURVEY_LANGUAGE_KEY
    );
  });

  test("trims input and strips a quality weight", () => {
    expect(matchSurveyLanguage(withDefault(language("de-DE")), "  de-DE;q=0.8 ")).toBe("de-DE");
  });

  test("returns null for empty, malformed and unknown input", () => {
    const languages = withDefault(language("de-DE"));
    expect(matchSurveyLanguage(languages, undefined)).toBeNull();
    expect(matchSurveyLanguage(languages, null)).toBeNull();
    expect(matchSurveyLanguage(languages, "   ")).toBeNull();
    expect(matchSurveyLanguage(languages, ";q=1")).toBeNull();
    expect(matchSurveyLanguage(languages, "!!")).toBeNull();
    expect(matchSurveyLanguage(languages, "xx")).toBeNull();
    expect(matchSurveyLanguage([], "de")).toBeNull();
  });
});

describe("matchSurveyLanguage — Latin American Spanish needs a plain regional tag", () => {
  test("a tag with a script, variant or extension keeps the es-ES base default", () => {
    const spanish = withDefault(language("es-ES"), language("es-419"));
    expect(matchSurveyLanguage(spanish, "es-MX-u-nu-latn")).toBe("es-ES");
    expect(matchSurveyLanguage(spanish, "es-MX-fonipa")).toBe("es-ES");
    expect(matchSurveyLanguage(spanish, "es-AR-x-test")).toBe("es-ES");
  });
});

describe("getLatinAmericanSpanishRequests", () => {
  test("lists the Latin American Spanish tags only for a survey with an enabled es-419", () => {
    expect(getLatinAmericanSpanishRequests(withDefault(language("es_419")))).toEqual(
      expect.arrayContaining(["es-MX", "es-AR", "es-US", "es-419"])
    );
    expect(getLatinAmericanSpanishRequests(withDefault(language("es-419")))).not.toContain("es-ES");
    expect(getLatinAmericanSpanishRequests(withDefault(language("es-419", { enabled: false })))).toEqual([]);
    expect(getLatinAmericanSpanishRequests(withDefault(language("es-ES"), language("es-MX")))).toEqual([]);
  });
});

describe("resolveSurveyLanguage", () => {
  const germanEnglish = [language("en-US", { isDefault: true }), language("de-DE")];

  test("an explicit language wins over the browser languages", () => {
    expect(
      resolveSurveyLanguage({
        languages: withDefault(language("de-DE"), language("fr-FR")),
        explicitLanguage: "fr",
        browserLanguages: ["de-DE"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "fallback",
      })
    ).toBe("fr-FR");
  });

  test("uses the browser language only when the survey opted in", () => {
    const input = {
      languages: germanEnglish,
      browserLanguages: ["de-DE", "en"],
      unmatchedExplicitLanguage: "fallback" as const,
    };
    expect(resolveSurveyLanguage({ ...input, autoSelectLanguage: true })).toBe("de-DE");
    expect(resolveSurveyLanguage({ ...input, autoSelectLanguage: false })).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
    expect(resolveSurveyLanguage({ ...input, autoSelectLanguage: null })).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
    expect(resolveSurveyLanguage({ ...input, autoSelectLanguage: undefined })).toBe(
      DEFAULT_SURVEY_LANGUAGE_KEY
    );
  });

  test("tries each browser language through every tier before the next one (D5)", () => {
    expect(
      resolveSurveyLanguage({
        languages: [language("de-DE", { isDefault: true }), language("en-US")],
        browserLanguages: ["en-GB", "de-DE"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "fallback",
      })
    ).toBe("en-US");
  });

  test("moves past browser languages that match nothing", () => {
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        browserLanguages: ["fr-FR", "ja", "de-AT"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "fallback",
      })
    ).toBe("de-DE");
  });

  test("falls back to the default when no browser language matches", () => {
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        browserLanguages: ["fr-FR"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "fallback",
      })
    ).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
  });

  test("stops after the candidate cap", () => {
    const filler = Array.from({ length: MAX_BROWSER_LANGUAGE_CANDIDATES }, () => "fr-FR");
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        browserLanguages: [...filler, "de-DE"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "fallback",
      })
    ).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
  });

  describe("an explicit language that matches nothing", () => {
    test("falls through to the browser language, then the default, for link surveys", () => {
      const input = {
        languages: germanEnglish,
        explicitLanguage: "xx",
        unmatchedExplicitLanguage: "fallback" as const,
      };
      expect(resolveSurveyLanguage({ ...input, browserLanguages: ["de-DE"], autoSelectLanguage: true })).toBe(
        "de-DE"
      );
      expect(resolveSurveyLanguage({ ...input, browserLanguages: ["fr"], autoSelectLanguage: true })).toBe(
        DEFAULT_SURVEY_LANGUAGE_KEY
      );
      expect(
        resolveSurveyLanguage({ ...input, browserLanguages: ["de-DE"], autoSelectLanguage: false })
      ).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
    });

    test("skips the survey in the SDK even when a browser language would match (D4)", () => {
      expect(
        resolveSurveyLanguage({
          languages: germanEnglish,
          explicitLanguage: "fr",
          browserLanguages: ["de-DE"],
          autoSelectLanguage: true,
          unmatchedExplicitLanguage: "skip",
        })
      ).toBeNull();
    });
  });

  test("the SDK uses the browser language when no explicit language is set", () => {
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        explicitLanguage: undefined,
        browserLanguages: ["de-DE"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "skip",
      })
    ).toBe("de-DE");
  });

  test("a blank explicit language counts as none", () => {
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        explicitLanguage: "  ",
        browserLanguages: ["de"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "skip",
      })
    ).toBe("de-DE");
  });

  test("an explicit language matching the default returns the default sentinel", () => {
    expect(
      resolveSurveyLanguage({
        languages: germanEnglish,
        explicitLanguage: "en",
        unmatchedExplicitLanguage: "skip",
      })
    ).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
  });
});

// What the client environment endpoint serves an app survey (ENG-1067): the real languages, then a
// duplicate under each legacy code so SDKs that only match exactly keep matching (ENG-3961).
describe("legacy duplicate entries from the client environment endpoint", () => {
  const legacyAugmented = [
    language("de-DE"),
    language("en-US", { isDefault: true }),
    language("de"),
    language("en", { isDefault: true }),
  ];

  test.each([
    ["de", "de-DE"],
    ["DE", "de-DE"],
    ["de-DE", "de-DE"],
    ["en", DEFAULT_SURVEY_LANGUAGE_KEY],
    ["en-US", DEFAULT_SURVEY_LANGUAGE_KEY],
    ["fr", null],
  ])("matchSurveyLanguage(%s) resolves to %s, never to a legacy duplicate", (requested, expected) => {
    expect(matchSurveyLanguage(legacyAugmented, requested)).toBe(expected);
  });

  test("resolves every legacy spelling to its canonical sibling", () => {
    const chinese = withDefault(
      language("zh-Hans-CN"),
      language("pt-BR"),
      language("zh"),
      language("zh-CN"),
      language("zh-Hans"),
      language("pt")
    );
    expect(matchSurveyLanguage(chinese, "zh")).toBe("zh-Hans-CN");
    expect(matchSurveyLanguage(chinese, "zh-CN")).toBe("zh-Hans-CN");
    expect(matchSurveyLanguage(chinese, "zh_hans")).toBe("zh-Hans-CN");
    expect(matchSurveyLanguage(chinese, "pt")).toBe("pt-BR");
  });

  test("resolves to the canonical sibling whatever order the entries are stored in", () => {
    expect(matchSurveyLanguage(withDefault(language("de"), language("de-DE")), "de")).toBe("de-DE");
    expect(matchSurveyLanguage(withDefault(language("de"), language("de-DE")), "de-AT")).toBe("de-DE");
  });

  test("keeps a legacy code that has no canonical sibling (an unmigrated survey)", () => {
    const unmigrated = withDefault(language("de"));
    expect(matchSurveyLanguage(unmigrated, "de")).toBe("de");
    expect(matchSurveyLanguage(unmigrated, "de-DE")).toBe("de");
  });

  test("an explicit or browser de resolves to de-DE in the SDK; fr still skips", () => {
    const sdk = { languages: legacyAugmented, unmatchedExplicitLanguage: "skip" as const };
    expect(resolveSurveyLanguage({ ...sdk, explicitLanguage: "de" })).toBe("de-DE");
    expect(resolveSurveyLanguage({ ...sdk, browserLanguages: ["de"], autoSelectLanguage: true })).toBe(
      "de-DE"
    );
    expect(resolveSurveyLanguage({ ...sdk, explicitLanguage: "en" })).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
    expect(resolveSurveyLanguage({ ...sdk, explicitLanguage: "fr" })).toBeNull();
  });
});

describe("getContinuedLanguage", () => {
  const languages = withDefault(language("de"), language("fr-FR", { enabled: false }));

  test("the response's language, whatever the page shows, also under the survey's legacy code", () => {
    expect(getContinuedLanguage(languages, "de", "default")).toBe("de");
    expect(getContinuedLanguage(languages, "de-DE", "default")).toBe("de");
  });

  test("a language switched off keeps the page's, also when the survey has another region of it", () => {
    const withRegion = withDefault(language("fr-FR", { enabled: false }), language("fr-CA"));
    expect(getContinuedLanguage(withRegion, "fr-FR", "default")).toBe("default");
    expect(getContinuedLanguage(withRegion, "fr-CA", "default")).toBe("fr-CA");
  });

  test("the survey's default language is the renderer's default", () => {
    expect(getContinuedLanguage(languages, "it-IT", "de")).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
    expect(getContinuedLanguage([], "de-DE", "de")).toBe(DEFAULT_SURVEY_LANGUAGE_KEY);
  });

  test("a language the survey no longer offers keeps the page's language", () => {
    expect(getContinuedLanguage(languages, "fr-FR", "de")).toBe("de");
    expect(getContinuedLanguage(languages, null, "de")).toBe("de");
  });
});
