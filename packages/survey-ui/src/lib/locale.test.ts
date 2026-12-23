import { de, enUS, fr, ptBR } from "date-fns/locale";
import { describe, expect, test } from "vitest";
import { ON_DEMAND_DATE_FNS_LOCALE_KEYS } from "./date-fns-locale-keys";
import {
  getDateFnsLocale,
  getDateFnsLocaleKey,
  isDateFnsLocaleLoaded,
  isDateFnsLocaleSettled,
  pickShownDateFnsLocale,
  registerDateFnsLocale,
} from "./locale";

describe("getDateFnsLocaleKey", () => {
  test("returns enUS when localeCode is undefined", () => {
    expect(getDateFnsLocaleKey()).toBe("enUS");
  });

  test("returns enUS when localeCode is empty string", () => {
    expect(getDateFnsLocaleKey("")).toBe("enUS");
  });

  test("handles English locales", () => {
    expect(getDateFnsLocaleKey("en")).toBe("enUS");
    expect(getDateFnsLocaleKey("en-US")).toBe("enUS");
    expect(getDateFnsLocaleKey("EN-US")).toBe("enUS");
  });

  test("handles German locales", () => {
    expect(getDateFnsLocaleKey("de")).toBe("de");
    expect(getDateFnsLocaleKey("de-DE")).toBe("de");
    expect(getDateFnsLocaleKey("DE")).toBe("de");
  });

  test("handles Spanish locales", () => {
    expect(getDateFnsLocaleKey("es")).toBe("es");
    expect(getDateFnsLocaleKey("es-ES")).toBe("es");
  });

  test("handles French locales", () => {
    expect(getDateFnsLocaleKey("fr")).toBe("fr");
    expect(getDateFnsLocaleKey("fr-FR")).toBe("fr");
  });

  test("handles Japanese locales", () => {
    expect(getDateFnsLocaleKey("ja")).toBe("ja");
    expect(getDateFnsLocaleKey("ja-JP")).toBe("ja");
  });

  test("handles Dutch locales", () => {
    expect(getDateFnsLocaleKey("nl")).toBe("nl");
    expect(getDateFnsLocaleKey("nl-NL")).toBe("nl");
  });

  test("handles Portuguese locales - Brazilian", () => {
    expect(getDateFnsLocaleKey("pt")).toBe("ptBR");
    expect(getDateFnsLocaleKey("pt-BR")).toBe("ptBR");
    expect(getDateFnsLocaleKey("pt-br")).toBe("ptBR");
  });

  test("handles Portuguese locales - Portugal", () => {
    expect(getDateFnsLocaleKey("pt-PT")).toBe("pt");
    expect(getDateFnsLocaleKey("pt-pt")).toBe("pt");
  });

  test("handles Romanian locales", () => {
    expect(getDateFnsLocaleKey("ro")).toBe("ro");
    expect(getDateFnsLocaleKey("ro-RO")).toBe("ro");
  });

  test("handles Arabic locales", () => {
    expect(getDateFnsLocaleKey("ar")).toBe("ar");
    expect(getDateFnsLocaleKey("ar-SA")).toBe("ar");
  });

  test("handles Italian locales", () => {
    expect(getDateFnsLocaleKey("it")).toBe("it");
    expect(getDateFnsLocaleKey("it-IT")).toBe("it");
  });

  test("handles Russian locales", () => {
    expect(getDateFnsLocaleKey("ru")).toBe("ru");
    expect(getDateFnsLocaleKey("ru-RU")).toBe("ru");
  });

  test("handles Uzbek locales", () => {
    expect(getDateFnsLocaleKey("uz")).toBe("uz");
    expect(getDateFnsLocaleKey("uz-UZ")).toBe("uz");
  });

  test("handles Hindi locales", () => {
    expect(getDateFnsLocaleKey("hi")).toBe("hi");
    expect(getDateFnsLocaleKey("hi-IN")).toBe("hi");
  });

  test("handles Chinese Simplified locales", () => {
    expect(getDateFnsLocaleKey("zh")).toBe("zhCN");
    expect(getDateFnsLocaleKey("zh-Hans")).toBe("zhCN");
    expect(getDateFnsLocaleKey("zh-hans")).toBe("zhCN");
    expect(getDateFnsLocaleKey("zh-CN")).toBe("zhCN");
    expect(getDateFnsLocaleKey("zh-cn")).toBe("zhCN");
  });

  test("handles Chinese Traditional locales", () => {
    expect(getDateFnsLocaleKey("zh-Hant")).toBe("zhTW");
    expect(getDateFnsLocaleKey("zh-hant")).toBe("zhTW");
    expect(getDateFnsLocaleKey("zh-TW")).toBe("zhTW");
    expect(getDateFnsLocaleKey("zh-tw")).toBe("zhTW");
    expect(getDateFnsLocaleKey("zh-HK")).toBe("zhTW");
    expect(getDateFnsLocaleKey("zh-hk")).toBe("zhTW");
  });

  test("returns enUS for unknown locale codes", () => {
    expect(getDateFnsLocaleKey("unknown")).toBe("enUS");
    expect(getDateFnsLocaleKey("xx-XX")).toBe("enUS");
  });

  test("handles case-insensitive locale codes", () => {
    expect(getDateFnsLocaleKey("FR")).toBe("fr");
    expect(getDateFnsLocaleKey("Fr-Fr")).toBe("fr");
  });
});

// Only English is bundled (ENG-7994): every other locale arrives through `registerDateFnsLocale` once the
// survey runtime has loaded it, and anything not (yet) in memory renders English, as an unknown code does.
describe("getDateFnsLocale", () => {
  test("returns enUS for English, no code and unknown codes without anything registered", () => {
    expect(getDateFnsLocale()).toBe(enUS);
    expect(getDateFnsLocale("en-GB")).toBe(enUS);
    expect(getDateFnsLocale("xx-XX")).toBe(enUS);
    expect(isDateFnsLocaleSettled("en-US")).toBe(true);
    expect(isDateFnsLocaleLoaded("en-US")).toBe(true);
  });

  test("returns enUS for a locale that has not been loaded", () => {
    expect(isDateFnsLocaleSettled("fr-FR")).toBe(false);
    expect(getDateFnsLocale("fr-FR").code).toBe("en-US");
  });

  test("returns a registered locale for every code that maps to it", () => {
    registerDateFnsLocale("de", de);
    expect(getDateFnsLocale("de")).toBe(de);
    expect(getDateFnsLocale("de-AT")).toBe(de);
    expect(isDateFnsLocaleLoaded("de-DE")).toBe(true);
  });

  test("keeps pt-BR and pt-PT apart", () => {
    registerDateFnsLocale("ptBR", ptBR);
    expect(getDateFnsLocale("pt-BR")).toBe(ptBR);
    expect(getDateFnsLocale("pt")).toBe(ptBR);
    expect(getDateFnsLocale("pt-PT")).toBe(enUS);
  });

  test("a failed load falls back to enUS and counts as settled but not loaded, so it can be retried", () => {
    registerDateFnsLocale("ja", null);
    expect(getDateFnsLocale("ja")).toBe(enUS);
    expect(isDateFnsLocaleSettled("ja")).toBe(true);
    expect(isDateFnsLocaleLoaded("ja")).toBe(false);
  });
});

describe("pickShownDateFnsLocale", () => {
  test("shows a loaded locale", () => {
    expect(pickShownDateFnsLocale(de, undefined)).toBe(de);
    expect(pickShownDateFnsLocale(de, fr)).toBe(de);
  });

  test("shows English once a load has failed", () => {
    expect(pickShownDateFnsLocale(null, fr)).toBe(enUS);
  });

  test("keeps the locale shown before while the next one is on its way, English on the first render", () => {
    expect(pickShownDateFnsLocale(undefined, fr)).toBe(fr);
    expect(pickShownDateFnsLocale(undefined, undefined)).toBe(enUS);
  });
});

// The build publishes one file per key in ON_DEMAND_DATE_FNS_LOCALE_KEYS. A key no code maps to is a file
// nobody loads; a mapped key missing from the list is a locale the build never publishes.
describe("ON_DEMAND_DATE_FNS_LOCALE_KEYS", () => {
  const mappedCodes = [
    "ar",
    "de",
    "es",
    "fr",
    "hi",
    "it",
    "ja",
    "nl",
    "pt-PT",
    "pt",
    "ro",
    "ru",
    "uz",
    "zh-Hans",
    "zh-Hant",
  ];

  test("is exactly the non-English locales the mapping produces", () => {
    const mappedKeys = new Set(mappedCodes.map((code) => getDateFnsLocaleKey(code)));
    expect([...mappedKeys].sort()).toEqual([...ON_DEMAND_DATE_FNS_LOCALE_KEYS].sort());
  });
});
