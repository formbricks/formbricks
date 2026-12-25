import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_SURVEY_LANGUAGE_CODE,
  SURVEY_RUNTIME_LANGUAGE_CODES,
} from "@formbricks/i18n-utils/survey-runtime-languages";
import { hasDateFnsLocaleSettled, loadDateFnsLocale } from "./date-fns-locale-loader";
import i18n, {
  hasLanguageLoaded,
  loadLanguage,
  resolveFallbackBundles,
  setLocaleBaseUrl,
  toI18nLanguage,
} from "./i18n.config";

// The date question's locale loads beside the strings; its own behaviour is covered in
// date-fns-locale-loader.test.ts, so here it only has to be asked for and answer.
vi.mock("./date-fns-locale-loader", () => ({
  loadDateFnsLocale: vi.fn<typeof loadDateFnsLocale>(async () => undefined),
  hasDateFnsLocaleSettled: vi.fn<typeof hasDateFnsLocaleSettled>(() => true),
}));

// Locks down the locale-to-bundle fallback contract (ENG-1067). Bundles are keyed by each language's
// canonical CLDR-default tag (`de-DE`, `pt-BR`, `zh-Hans-CN`); resolveFallbackBundles maps any requested
// tag to the bundle we actually ship, then English. SCRIPT is preserved (so Traditional Chinese never
// borrows the Simplified bundle); region is not. The list it returns is what i18next tries *after* the
// requested tag itself, so a request that already equals its default bundle just yields ["en-US"].
describe("resolveFallbackBundles", () => {
  test("a non-default region resolves to its language's default bundle", () => {
    expect(resolveFallbackBundles("de-AT")).toEqual(["de-DE", "en-US"]);
    expect(resolveFallbackBundles("pt-PT")).toEqual(["pt-BR", "en-US"]);
    expect(resolveFallbackBundles("ar-SA")).toEqual(["ar-EG", "en-US"]);
  });

  test("a bare language resolves to its canonical default bundle", () => {
    expect(resolveFallbackBundles("de")).toEqual(["de-DE", "en-US"]);
  });

  test("case is normalized (BCP-47 is case-insensitive)", () => {
    expect(resolveFallbackBundles("DE-de")).toEqual(["de-DE", "en-US"]);
  });

  test("the canonical default tag itself only falls back to English", () => {
    expect(resolveFallbackBundles("de-DE")).toEqual(["en-US"]);
  });

  test("script is preserved: Traditional Chinese never borrows the Simplified bundle", () => {
    // zh-Hant-TW carries an explicit Hant script -> resolves to the Traditional default, which equals the
    // requested tag, so it falls straight through to English. Crucially NOT zh-Hans-CN.
    expect(resolveFallbackBundles("zh-Hant-TW")).toEqual(["en-US"]);
    expect(resolveFallbackBundles("zh-Hant-TW")).not.toContain("zh-Hans-CN");
    // zh-Hant without a region resolves to the Traditional default tag, which is the shipped bundle.
    expect(resolveFallbackBundles("zh-Hant")).toEqual(["zh-Hant-TW", "en-US"]);
    // Legacy tags carry the script only in the region; recovering it keeps them off the Simplified bundle.
    expect(resolveFallbackBundles("zh-TW")).toEqual(["zh-Hant-TW", "en-US"]);
    expect(resolveFallbackBundles("zh-HK")).toEqual(["zh-Hant-TW", "en-US"]);
    // Simplified legacy tags still resolve to Simplified.
    expect(resolveFallbackBundles("zh-CN")).toEqual(["zh-Hans-CN", "en-US"]);
    expect(resolveFallbackBundles("zh")).toEqual(["zh-Hans-CN", "en-US"]);
  });

  test("recovering the script does not leak a script subtag into non-script languages", () => {
    // de-AT/pt-PT canonicalize to themselves (both are catalog tags), so no script is recovered and the
    // region is still dropped — a Latin-script tag like `de-Latn-DE` would miss every shipped bundle.
    expect(resolveFallbackBundles("de-AT")).toEqual(["de-DE", "en-US"]);
    expect(resolveFallbackBundles("pt-PT")).toEqual(["pt-BR", "en-US"]);
    expect(resolveFallbackBundles("ur-IN")).toEqual(["ur-PK", "en-US"]);
  });

  test("the newly shipped languages resolve to their own bundle", () => {
    expect(resolveFallbackBundles("id")).toEqual(["id-ID", "en-US"]);
    expect(resolveFallbackBundles("ur")).toEqual(["ur-PK", "en-US"]);
    expect(resolveFallbackBundles("vi")).toEqual(["vi-VN", "en-US"]);
    expect(resolveFallbackBundles("km")).toEqual(["km-KH", "en-US"]);
    expect(resolveFallbackBundles("ne")).toEqual(["ne-NP", "en-US"]);
    expect(resolveFallbackBundles("ms")).toEqual(["ms-MY", "en-US"]);
  });

  test("an unknown but syntactically valid tag falls back to English", () => {
    expect(resolveFallbackBundles("xx")).toEqual(["en-US"]);
  });

  test("invalid or empty tags fall back to English", () => {
    expect(resolveFallbackBundles("")).toEqual(["en-US"]);
    expect(resolveFallbackBundles("123")).toEqual(["en-US"]);
    expect(resolveFallbackBundles("!!!")).toEqual(["en-US"]);
    // Underscore is not a valid BCP-47 separator -> Intl.Locale throws -> English (NOT de-DE).
    expect(resolveFallbackBundles("DE_de")).toEqual(["en-US"]);
  });
});

describe("shipped bundles", () => {
  const localeFiles = readdirSync(new URL("../../locales/", import.meta.url))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.replace(/\.json$/, ""));
  const byLocale = (a: string, b: string): number => a.localeCompare(b);

  // Every language the runtime advertises must have a bundle that can actually be served — inlined for
  // English, fetchable from /js/locales for the rest. Advertising one with no bundle behind it is the
  // bug this guards (ENG-2068): the survey renders English chrome around translated questions.
  test("every supported language has a bundle on disk to serve", () => {
    const supported = (i18n.options.supportedLngs || []).filter((code: string) => code !== "cimode");
    expect([...supported].sort(byLocale)).toEqual([...localeFiles].sort(byLocale));
  });

  // The whole point of loading on demand: shipping a second bundle inside the widget puts that language
  // back on every respondent's download, whether they speak it or not.
  test("English is the only bundle compiled into the widget", () => {
    expect(Object.keys(i18n.options.resources ?? {})).toEqual(["en-US"]);
  });

  // SURVEY_RUNTIME_LANGUAGE_CODES is what the workspace default-survey-language picker offers
  // (ENG-2816). Offering a language whose bundle we do not ship is the bug that setting exists to
  // avoid, so the list has to be provably the shipped set — not a copy of it that can rot.
  test("the runtime language list matches the bundles on disk", () => {
    expect([...SURVEY_RUNTIME_LANGUAGE_CODES].sort(byLocale)).toEqual([...localeFiles].sort(byLocale));
  });

  test("survey strings resolve once a shipped bundle is loaded", () => {
    for (const code of ["id-ID", "km-KH", "ko-KR", "ms-MY", "ne-NP", "ur-PK", "vi-VN", "zh-Hant-TW"]) {
      const bundle = JSON.parse(
        readFileSync(new URL(`../../locales/${code}.json`, import.meta.url), "utf-8")
      ) as Record<string, unknown>;
      i18n.addResourceBundle(code, "translation", bundle);

      const required = i18n.getFixedT(code)("common.required");
      expect(required).not.toBe("common.required");
      expect(required).not.toBe(i18n.getFixedT("en-US")("common.required"));

      i18n.removeResourceBundle(code, "translation");
    }
  });

  // ENG-3938: a Malay survey renders its controls and validation messages in Malay, not English.
  test("Malay survey strings resolve from the ms-MY bundle", () => {
    const bundle = JSON.parse(
      readFileSync(new URL("../../locales/ms-MY.json", import.meta.url), "utf-8")
    ) as Record<string, unknown>;
    i18n.addResourceBundle("ms-MY", "translation", bundle);

    try {
      const t = i18n.getFixedT(toI18nLanguage("ms"));
      expect(t("common.required")).toBe("Wajib");
      expect(t("common.next")).toBe("Seterusnya");
      // "Tatal" and "e-mel" are Malaysian Malay; the Indonesian bundle says "Gulir" and "email".
      expect(t("common.scroll_to_bottom")).toBe("Tatal ke bawah");
      expect(t("errors.please_enter_a_valid_email_address")).toBe("Sila masukkan alamat e-mel yang sah");
    } finally {
      i18n.removeResourceBundle("ms-MY", "translation");
    }
  });
});

describe("loadLanguage", () => {
  const appUrl = "https://app.formbricks.com";
  const baseUrl = `${appUrl}/js/locales`;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    setLocaleBaseUrl(appUrl);
    fetchMock = vi.fn<typeof fetch>(async () => Response.json({ common: { next: "x" } }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // English is compiled in, not fetched, and every fallback assertion here rests on it resolving to a
    // real string. Stripping it too would let a test compare two unresolved key echoes and pass.
    for (const code of SURVEY_RUNTIME_LANGUAGE_CODES) {
      if (code !== DEFAULT_SURVEY_LANGUAGE_CODE) i18n.removeResourceBundle(code, "translation");
    }
  });

  const requestedUrls = (): string[] =>
    fetchMock.mock.calls.map(([input]) =>
      typeof input === "string" ? input : "url" in input ? input.url : input.href
    );

  // A survey language is stored un-canonicalized and most region variants ship no file of their own —
  // `de-AT` is served by `de-DE.json`, `en-GB` by the bundled English. Fetching the requested tag would
  // 404 on every one of them and silently fall back to English.
  test.each([
    ["de-AT", "de-DE"],
    ["de-LU", "de-DE"],
    ["fr-BE", "fr-FR"],
    ["it-CH", "it-CH"],
    ["nl-BE", "nl-BE"],
    ["pt-PT", "pt-BR"],
    ["zh-TW", "zh-Hant-TW"],
    ["de", "de-DE"],
  ])("%s is fetched from its language's bundle, %s", async (requested, bundle) => {
    await loadLanguage(requested);
    expect(requestedUrls()).toHaveLength(1);
    expect(requestedUrls()[0]).toContain(`${baseUrl}/${bundle}.json?v=`);
  });

  test("English and its variants never cost a request", async () => {
    await loadLanguage("en-US");
    await loadLanguage("en-GB");
    await loadLanguage("en-AU");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a language with no bundle at all never costs a request", async () => {
    await loadLanguage("fa-IR");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("concurrent and repeat asks for one bundle share a single request", async () => {
    await Promise.all([loadLanguage("de-DE"), loadLanguage("de-AT"), loadLanguage("de")]);
    await loadLanguage("de-DE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a failed fetch leaves the survey renderable in English", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(loadLanguage("pl-PL")).resolves.toBeUndefined();
    expect(i18n.hasResourceBundle("pl-PL", "translation")).toBe(false);

    // Pinned to the string, not just to "matches English": both sides echo the key back when no bundle
    // is loaded at all, so comparing them alone would pass on two failures as readily as on a fallback.
    const english = i18n.getFixedT(DEFAULT_SURVEY_LANGUAGE_CODE)("common.required");
    expect(english).toBe("Required");
    expect(i18n.getFixedT("pl-PL")("common.required")).toBe(english);
  });

  // i18next resolves a tag against `supportedLngs` by base language and takes the first `zh-*` entry,
  // which is Simplified — so the tag handed to it has to be the bundle that was actually fetched.
  test.each(["zh-TW", "zh-HK", "zh-Hant-HK", "zh-Hant-MO", "zh-Hant"])(
    "%s renders the Traditional bundle it fetched, not English",
    async (requested) => {
      fetchMock.mockResolvedValue(Response.json({ common: { required: "必填" } }));
      await loadLanguage(requested);
      await i18n.changeLanguage(toI18nLanguage(requested));
      expect(i18n.t("common.required")).toBe("必填");
    }
  );

  // The SDK and the link survey pass an absolute appUrl, which is what lets a mobile WebView — whose
  // null base URL cannot resolve a root-relative path — reach the bundles at all.
  test("the bundles are addressed under the deployment's own appUrl", async () => {
    await loadLanguage("pl-PL");
    expect(requestedUrls()[0].startsWith(`${appUrl}/js/locales/`)).toBe(true);
  });

  // The preview and editor render on the app's own origin and pass no appUrl, so a relative path is
  // both correct and all they can use.
  test("without an appUrl the path stays relative to the app's own origin", async () => {
    setLocaleBaseUrl(undefined);
    await loadLanguage("pl-PL");
    expect(requestedUrls()[0].startsWith("/js/locales/pl-PL.json?v=")).toBe(true);
  });
});

describe("hasLanguageLoaded", () => {
  test("is true for English without a fetch, false for an unfetched language", () => {
    expect(hasLanguageLoaded("en-US")).toBe(true);
    expect(hasLanguageLoaded("en-GB")).toBe(true);
    expect(hasLanguageLoaded("pl-PL")).toBe(false);
  });

  // The provider asks about the requested tag; the answer has to be about the bundle that serves it, or
  // a loaded `de-DE` would read as missing for `de-AT` and refetch on every render.
  test("answers for the bundle that serves the tag, not the tag", () => {
    i18n.addResourceBundle("de-DE", "translation", { common: { next: "Weiter" } });
    expect(hasLanguageLoaded("de-AT")).toBe(true);
    i18n.removeResourceBundle("de-DE", "translation");
    expect(hasLanguageLoaded("de-AT")).toBe(false);
  });

  // ENG-7994: the date question's locale is part of a language being ready, or the provider would paint a
  // date picker in English and swap.
  test("is false until the language's date locale is in memory too", () => {
    vi.mocked(hasDateFnsLocaleSettled).mockReturnValueOnce(false);
    expect(hasLanguageLoaded("en-US")).toBe(false);
    expect(hasLanguageLoaded("en-US")).toBe(true);
  });
});

describe("loadLanguage and the date locale", () => {
  test("loads the date locale for the requested tag alongside the strings, English included", async () => {
    await loadLanguage("pt-PT");
    await loadLanguage("en-US");
    expect(loadDateFnsLocale).toHaveBeenCalledWith("pt-PT");
    expect(loadDateFnsLocale).toHaveBeenCalledWith("en-US");
  });
});
