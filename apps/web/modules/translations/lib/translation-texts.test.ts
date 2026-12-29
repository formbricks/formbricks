import { describe, expect, test } from "vitest";
import {
  type TTranslationText,
  getMissingTexts,
  groupTexts,
  hasTranslations,
  isBlankTranslation,
} from "./translation-texts";

const text = (key: string, overrides: Partial<TTranslationText> = {}): TTranslationText => ({
  key,
  group: null,
  label: key,
  original: "Hello",
  isRichText: false,
  translations: {},
  ...overrides,
});

describe("isBlankTranslation", () => {
  test("an emptied rich-text editor's wrapper is blank, plain text that looks like markup is not", () => {
    expect(isBlankTranslation("<p><br></p>", true)).toBe(true);
    expect(isBlankTranslation("<p>Hallo</p>", true)).toBe(false);
    expect(isBlankTranslation("<p></p>", false)).toBe(false);
    expect(isBlankTranslation("  ", false)).toBe(true);
    expect(isBlankTranslation(undefined, false)).toBe(true);
  });
});

describe("getMissingTexts", () => {
  test("lists texts without a translation, but not those with nothing to translate", () => {
    const texts = [
      text("translated", { translations: { "de-DE": "Hallo" } }),
      text("missing"),
      text("blank", { translations: { "de-DE": " " } }),
      text("emptyRich", { isRichText: true, translations: { "de-DE": "<p></p>" } }),
      text("noOriginal", { original: "" }),
    ];
    expect(getMissingTexts(texts, "de-DE").map(({ key }) => key)).toEqual(["missing", "blank", "emptyRich"]);
  });
});

describe("hasTranslations", () => {
  test("is per language, and a translation of a text without an original counts: removing would delete it", () => {
    const texts = [text("alt", { original: "", translations: { "de-DE": "Bild", "fr-FR": "" } })];
    expect(hasTranslations(texts, "de-DE")).toBe(true);
    expect(hasTranslations(texts, "fr-FR")).toBe(false);
  });
});

describe("groupTexts", () => {
  test("puts consecutive texts of one group together, in order", () => {
    const first = { id: "a", label: "A" };
    const second = { id: "b", label: "B" };
    const groups = groupTexts([
      text("name"),
      text("1", { group: first }),
      text("2", { group: { ...first } }),
      text("3", { group: second }),
    ]);
    expect(groups.map(({ group, texts }) => [group?.id, texts.map(({ key }) => key)])).toEqual([
      [undefined, ["name"]],
      ["a", ["1", "2"]],
      ["b", ["3"]],
    ]);
  });
});
