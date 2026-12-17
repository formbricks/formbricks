import { describe, expect, test } from "vitest";
import type { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { applySurveyLanguageToLabels, getI18nLanguage } from "./i18n-utils";
import i18n from "./i18n.config";

const lang = (code: string, isDefault = false, enabled = true): TSurveyLanguage =>
  ({ language: { code }, default: isDefault, enabled }) as unknown as TSurveyLanguage;

describe("getI18nLanguage", () => {
  test("resolves 'default' to the survey's default language code", () => {
    expect(getI18nLanguage("default", [lang("en-US", true), lang("de-DE")])).toBe("en-US");
  });

  test("falls back to 'en' when no default is configured", () => {
    expect(getI18nLanguage("default", [])).toBe("en");
  });

  test("returns the exact configured code", () => {
    expect(getI18nLanguage("de-DE", [lang("de-DE"), lang("en-US", true)])).toBe("de-DE");
  });

  test("resolves a legacy request against a migrated survey code (returns the stored canonical code)", () => {
    // request `de`, survey already migrated to `de-DE` -> render in `de-DE` (its content key)
    expect(getI18nLanguage("de", [lang("de-DE"), lang("en-US", true)])).toBe("de-DE");
    expect(getI18nLanguage("pt", [lang("pt-BR"), lang("en-US", true)])).toBe("pt-BR");
  });

  test("resolves a canonical request against a not-yet-migrated / stale-cached survey code", () => {
    // request `de-DE`, survey still stores legacy `de` -> render in `de` (its content key)
    expect(getI18nLanguage("de-DE", [lang("de"), lang("en", true)])).toBe("de");
  });

  test("resolves a bare request to a configured region code", () => {
    expect(getI18nLanguage("en", [lang("en-US", true)])).toBe("en-US");
  });

  test("matches case-insensitively and across underscores", () => {
    expect(getI18nLanguage("DE_de", [lang("de-DE"), lang("en-US", true)])).toBe("de-DE");
  });

  test("resolves a regional variant to the configured same-language code", () => {
    expect(getI18nLanguage("ar", [lang("ar-SA"), lang("en-US", true)])).toBe("ar-SA");
    expect(getI18nLanguage("en-GB", [lang("de-DE"), lang("en-US", true)])).toBe("en-US");
  });

  test("returns the requested code unchanged when nothing matches", () => {
    expect(getI18nLanguage("fr", [lang("de-DE"), lang("en-US", true)])).toBe("fr");
  });

  test("resolves a legacy request to the canonical code when the list also carries legacy duplicates", () => {
    // The client environment endpoint appends `de`/`en` duplicates for old SDKs (ENG-3961); content
    // is keyed `de-DE`, so the renderer must render — and pick its UI bundle — under `de-DE`.
    const legacyAugmented = [lang("de-DE"), lang("en-US", true), lang("de"), lang("en", true)];
    expect(getI18nLanguage("de", legacyAugmented)).toBe("de-DE");
    expect(getI18nLanguage("de-DE", legacyAugmented)).toBe("de-DE");
    expect(getI18nLanguage("en", legacyAugmented)).toBe("en-US");
  });
});

describe("applySurveyLanguageToLabels", () => {
  test("switches the survey's labels to the language a continued response was started in", async () => {
    await i18n.changeLanguage("en");

    await applySurveyLanguageToLabels("de-DE", [lang("en-US", true), lang("de-DE")]);

    expect(i18n.language).toMatch(/^de/);
  });

  test("maps the survey's default language to its own code", async () => {
    await i18n.changeLanguage("de");

    await applySurveyLanguageToLabels("default", [lang("en-US", true), lang("de-DE")]);

    expect(i18n.language).toMatch(/^en/);
  });
});
