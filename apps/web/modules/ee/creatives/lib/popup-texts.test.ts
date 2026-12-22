import { describe, expect, test } from "vitest";
import type { TPopupContent } from "./popup";
import {
  getPopupTranslatableTexts,
  getPopupTranslationProgress,
  getRunsToStartFrom,
  withPopupTranslation,
} from "./popup-texts";

/** What the Language tab lists of a Pop-up, and how a translation is written into its content. */

const content = (accessibleName: TPopupContent["accessibleName"] = null): TPopupContent => ({
  accessibleName,
  sections: [
    {
      id: "s1",
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [
        {
          id: "logo",
          type: "image",
          source: "brandKitLogo",
          url: null,
          width: "small",
          alt: { "en-US": "Acme" },
        },
        { id: "deco", type: "image", source: "upload", url: "/a.png", width: "full", alt: null },
        { id: "h1", type: "headline", text: { "en-US": "Join us", "de-DE": "Mach mit" } },
        { id: "t1", type: "text", text: { "en-US": [{ text: "Get news" }] } },
      ],
    },
    {
      id: "s2",
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [{ id: "b1", type: "button", label: { "en-US": "Sign up" } }],
    },
  ],
});

describe("getPopupTranslatableTexts", () => {
  test("lists every text of every item with its Section, an Image's Text alternative even while empty", () => {
    expect(
      getPopupTranslatableTexts(content(), "en-US").map(({ kind, key, ...rest }) => [
        kind,
        key,
        "sectionIndex" in rest ? rest.sectionIndex : null,
      ])
    ).toEqual([
      ["alt", "logo.alt", 0],
      ["alt", "deco.alt", 0],
      ["headline", "h1.text", 0],
      ["text", "t1.text", 0],
      ["buttonLabel", "b1.label", 1],
    ]);
  });

  test("the screen-reader name is listed while no filled Headline names the Pop-up, or it holds a name", () => {
    const withoutHeadline: TPopupContent = {
      ...content({ "en-US": "Offer" }),
      sections: content().sections.map((section) => ({
        ...section,
        items: section.items.filter((item) => item.type !== "headline"),
      })),
    };

    expect(getPopupTranslatableTexts(withoutHeadline, "en-US")[0]).toMatchObject({ kind: "accessibleName" });
    expect(getPopupTranslatableTexts(content(), "en-US").map(({ kind }) => kind)).not.toContain(
      "accessibleName"
    );
    expect(getPopupTranslatableTexts(content({ "en-US": "Offer" }), "en-US")[0]).toMatchObject({
      kind: "accessibleName",
    });
  });
});

describe("getPopupTranslationProgress", () => {
  test("counts the texts a language has its own wording for", () => {
    // The decorative Image's empty Text alternative has nothing to translate, so it isn't counted.
    expect(getPopupTranslationProgress(content(), "de-DE", "en-US")).toEqual({ translated: 1, total: 4 });
  });
});

describe("withPopupTranslation", () => {
  test("writes one language's wording into its item and keeps every other language's", () => {
    const original = content();
    const [alt, , , text, label] = getPopupTranslatableTexts(original, "en-US");
    let next = withPopupTranslation(original, alt, "de-DE", "Acme Logo");
    next = withPopupTranslation(next, text, "de-DE", [{ text: "Neuigkeiten", bold: true }]);
    next = withPopupTranslation(next, label, "de-DE", "Anmelden");

    expect(next.sections[0].items[0]).toMatchObject({ alt: { "en-US": "Acme", "de-DE": "Acme Logo" } });
    expect(next.sections[0].items[3]).toMatchObject({
      text: { "en-US": [{ text: "Get news" }], "de-DE": [{ text: "Neuigkeiten", bold: true }] },
    });
    expect(next.sections[1].items[0]).toMatchObject({ label: { "en-US": "Sign up", "de-DE": "Anmelden" } });
    expect(getPopupTranslationProgress(next, "de-DE", "en-US")).toEqual({ translated: 4, total: 4 });
  });

  test("writes the screen-reader name", () => {
    const original: TPopupContent = { ...content({ "en-US": "Offer" }), sections: [] };
    const [name] = getPopupTranslatableTexts(original, "en-US");

    expect(withPopupTranslation(original, name, "de-DE", "Angebot").accessibleName).toEqual({
      "en-US": "Offer",
      "de-DE": "Angebot",
    });
  });
});

describe("getRunsToStartFrom", () => {
  const linked = [{ text: "Read our " }, { text: "terms", href: "https://acme.test/terms" }];
  const textItem = (map: Record<string, { text: string; href?: string }[]>) =>
    getPopupTranslatableTexts(
      {
        accessibleName: null,
        sections: [{ ...content().sections[0], items: [{ id: "t", type: "text", text: map }] }],
      },
      "en-US"
    ).find((text) => text.kind === "text");

  test("offers the default's runs, links included, while the language has no wording", () => {
    const text = textItem({ "en-US": linked });
    if (!text) throw new Error("expected the Text");

    expect(getRunsToStartFrom(text, "de-DE", "en-US")).toEqual(linked);
  });

  test("offers nothing once translated, or when the default has no link", () => {
    const translated = textItem({ "en-US": linked, "de-DE": [{ text: "Lies die AGB" }] });
    const plain = textItem({ "en-US": [{ text: "Get news" }] });
    if (!translated || !plain) throw new Error("expected the Texts");

    expect(getRunsToStartFrom(translated, "de-DE", "en-US")).toBeNull();
    expect(getRunsToStartFrom(plain, "de-DE", "en-US")).toBeNull();
  });
});
