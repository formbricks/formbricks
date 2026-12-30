import { describe, expect, test } from "vitest";
import { type TTranslationRowProps, isSameTranslationRow } from "./translation-row-props";
import type { TTranslationText } from "./translation-texts";

const text = (overrides: Partial<TTranslationText> = {}): TTranslationText => ({
  key: "a",
  group: null,
  label: "Headline",
  original: "Hello",
  isRichText: true,
  translations: { "de-DE": "Hallo", "fr-FR": "Bonjour" },
  ...overrides,
});
const row = (overrides: Partial<TTranslationRowProps> = {}): TTranslationRowProps => ({
  text: text(),
  language: { code: "de-DE", name: "German" },
  field: {},
  isBusy: false,
  ...overrides,
});

describe("isSameTranslationRow", () => {
  test("a row whose text is equal but rebuilt, as after typing elsewhere, does not render again", () => {
    expect(isSameTranslationRow(row(), row())).toBe(true);
    const otherLanguageChanged = text({ translations: { "de-DE": "Hallo", "fr-FR": "Salut" } });
    expect(isSameTranslationRow(row(), row({ text: otherLanguageChanged }))).toBe(true);
  });

  test.each<[string, Partial<TTranslationRowProps>]>([
    ["its translation", { text: text({ translations: { "de-DE": "Hey" } }) }],
    ["the original", { text: text({ original: "Hi" }) }],
    ["its label", { text: text({ label: "Text" }) }],
    ["the language", { language: { code: "fr-FR", name: "French" } }],
    ["a run reaching it", { isBusy: true }],
    ["the lock", { field: { isLocked: true } }],
    ["the required mark", { field: { isRequired: true } }],
    ["what is beside the field", { field: { aside: "lock" } }],
    ["what is under the field", { field: { below: "12/500" } }],
    ["the length limit", { field: { maxLength: 5 } }],
  ])("renders again for %s", (_, change) => {
    expect(isSameTranslationRow(row(), row(change))).toBe(false);
  });

  test("a row with a recall follows every change, as another text may name it", () => {
    const recall = "#recall:q1/fallback:you#";
    const inOriginal = { text: text({ original: recall }) };
    const inTranslation = { text: text({ translations: { "de-DE": recall } }) };
    expect(isSameTranslationRow(row(inOriginal), row(inOriginal))).toBe(false);
    expect(isSameTranslationRow(row(inTranslation), row(inTranslation))).toBe(false);
  });
});
