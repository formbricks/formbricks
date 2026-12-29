// @vitest-environment jsdom
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { TCreativeEditorForm } from "./editor-form";
import { EMPTY_TRANSLATION } from "./languages-form";
import {
  fillCreativeTranslations,
  getCreativeTranslationTexts,
  toStoredHtml,
  withCreativeTranslation,
} from "./translation-texts";

const t = ((key: string, options?: { number?: number }) =>
  options?.number ? `${key} ${options.number}` : key) as unknown as TFunction;

type TForm = Pick<TCreativeEditorForm, "content" | "languages">;

const languages: TForm["languages"] = {
  defaultLanguage: "en-US",
  others: [{ code: "de-DE", enabled: true }],
  texts: { "de-DE": EMPTY_TRANSLATION },
  autoSelectLanguage: null,
};

const banner = (): TForm => ({
  content: {
    type: "banner",
    message: [{ text: "Down tonight. " }, { text: "Details", bold: true }],
    hasButton: true,
    buttonLabel: "Status",
    dismissible: true,
    accessibleName: "",
  },
  languages,
});

const popup = (): TForm => ({
  content: {
    type: "popup",
    accessibleName: null,
    sections: [
      {
        id: "s1",
        background: { type: "none" },
        contentPosition: "middle",
        contentBackground: null,
        items: [
          { id: "h1", type: "headline", text: { "en-US": "Join us", "de-DE": "Mach mit" } },
          { id: "t1", type: "text", text: { "en-US": [{ text: "Get news" }] } },
        ],
      },
    ],
  },
  languages,
});

const read = (form: TForm, key: string) =>
  getCreativeTranslationTexts(form, t).find((text) => text.key === key);

describe("getCreativeTranslationTexts", () => {
  test("lists a banner's texts, its message as markup and an untranslated one as empty", () => {
    const message = read(banner(), "message");
    expect(message).toMatchObject({ isRichText: true, group: null, translations: { "de-DE": "" } });
    expect(message?.original).toContain("Details");
    expect(read(banner(), "buttonLabel")).toMatchObject({ original: "Status", isRichText: false });
  });

  test("puts a Pop-up's texts under their Section", () => {
    expect(getCreativeTranslationTexts(popup(), t).map(({ key, group }) => [key, group?.label])).toEqual([
      ["h1.text", "workspace.creatives.popup.section_number 1"],
      ["t1.text", "workspace.creatives.popup.section_number 1"],
    ]);
  });

  test("knows when a translation is longer than Save accepts", () => {
    const headline = read(popup(), "h1.text");
    expect(headline?.exceedsLimit?.("x".repeat(200))).toBe(false);
    expect(headline?.exceedsLimit?.("x".repeat(201))).toBe(true);
    const body = read(popup(), "t1.text");
    expect(body?.exceedsLimit?.(`<p>${"x".repeat(2000)}</p>`)).toBe(false);
    expect(body?.exceedsLimit?.(`<p>${"x".repeat(2001)}</p>`)).toBe(true);
    const message = read(banner(), "message");
    expect(message?.exceedsLimit?.(`<p>${"x".repeat(2001)}</p>`)).toBe(true);
  });
});

describe("withCreativeTranslation", () => {
  test.each([
    ["a banner's message", banner(), "message"],
    ["a Pop-up's Text", popup(), "t1.text"],
  ])("keeps only the formatting and links %s may carry", (_label, form, key) => {
    const hostile =
      '<p><strong>Hallo</strong><img src=x onerror=alert(1)><a href="javascript:alert(1)">klick</a></p>';
    const stored = read(withCreativeTranslation(form, key, "de-DE", hostile), key)?.translations["de-DE"];
    expect(stored).toContain("Hallo");
    expect(stored).toContain("klick");
    expect(stored).not.toMatch(/javascript:|onerror|<img/);
  });

  test("storing what was read changes nothing, so the open editor is not reset", () => {
    const html = toStoredHtml("<p>Heute <strong>Abend</strong></p>");
    expect(toStoredHtml(html)).toBe(html);
    expect(toStoredHtml("<p><br></p>")).toBe("");
    expect(
      read(withCreativeTranslation(banner(), "message", "de-DE", html), "message")?.translations
    ).toEqual({
      "de-DE": html,
    });
  });
});

describe("fillCreativeTranslations", () => {
  test("fills empty texts and never replaces one that is translated", () => {
    const filled = fillCreativeTranslations(
      popup(),
      "de-DE",
      [
        { key: "h1.text", original: "Join us", value: "Komm dazu" },
        { key: "t1.text", original: read(popup(), "t1.text")?.original ?? "", value: "<p>Neuigkeiten</p>" },
      ],
      t
    );
    expect(read(filled, "h1.text")?.translations["de-DE"]).toBe("Mach mit");
    expect(read(filled, "t1.text")?.translations["de-DE"]).toContain("Neuigkeiten");
  });

  test("skips a text reworded since it was sent, and a language removed in the meantime", () => {
    const form = banner();
    const results = [{ key: "buttonLabel", original: "Old label", value: "Alt" }];
    expect(read(fillCreativeTranslations(form, "de-DE", results, t), "buttonLabel")?.translations).toEqual({
      "de-DE": "",
    });
    expect(fillCreativeTranslations(form, "fr-FR", results, t)).toBe(form);
  });
});
