import { describe, expect, test } from "vitest";
import {
  getEmailFooterVisibleLength,
  isSurveyEmailStyled,
  mergeBrandKitEmail,
  toBrandKitEmail,
} from "./email-style";

const UNSET = {
  logo: null,
  brand: null,
  brandText: null,
  cardBackground: null,
  cardText: null,
  canvasBackground: null,
  canvasText: null,
  footer: null,
  styleSurveyEmails: null,
};

describe("toBrandKitEmail", () => {
  test("a kit with no email style follows its survey style everywhere", () => {
    expect(toBrandKitEmail(null)).toEqual(UNSET);
    expect(toBrandKitEmail(undefined)).toEqual(UNSET);
  });

  test("names every field, set or not", () => {
    expect(toBrandKitEmail({ brand: "#0f766e", logo: { type: "none" } })).toEqual({
      ...UNSET,
      brand: "#0f766e",
      logo: { type: "none" },
    });
  });

  test("a stored field that is not valid follows the survey style, and the others stay", () => {
    expect(
      toBrandKitEmail({
        brand: "red",
        logo: { type: "custom", url: "javascript:alert(1)" },
        cardText: "#111111",
        stray: "x",
      })
    ).toEqual({ ...UNSET, cardText: "#111111" });
    expect(toBrandKitEmail("not an object")).toEqual(UNSET);
  });

  test("names whether survey emails use the style, and a value that is not a boolean counts as unset", () => {
    expect(toBrandKitEmail({ styleSurveyEmails: false })).toEqual({ ...UNSET, styleSurveyEmails: false });
    expect(toBrandKitEmail({ styleSurveyEmails: "no" })).toEqual(UNSET);
  });
});

describe("isSurveyEmailStyled", () => {
  // ADR 0098 update: kits that existed at the upgrade store `false`; every other kit styles its survey emails.
  test("only an explicit false keeps survey emails in the Formbricks look", () => {
    expect(isSurveyEmailStyled(null)).toBe(true);
    expect(isSurveyEmailStyled({})).toBe(true);
    expect(isSurveyEmailStyled({ styleSurveyEmails: null })).toBe(true);
    expect(isSurveyEmailStyled({ styleSurveyEmails: true })).toBe(true);
    expect(isSurveyEmailStyled({ styleSurveyEmails: false })).toBe(false);
  });
});

describe("mergeBrandKitEmail", () => {
  test("a patch changes only the fields it names", () => {
    expect(
      mergeBrandKitEmail({ brand: "#000000", footer: "<p>Hi</p>" }, { brand: "#ffffff", cardText: "#111111" })
    ).toEqual({ brand: "#ffffff", cardText: "#111111", footer: "<p>Hi</p>" });
  });

  test("null resets a field to the survey style, and nothing set stores nothing", () => {
    expect(mergeBrandKitEmail({ brand: "#000000", footer: "<p>Hi</p>" }, { brand: null })).toEqual({
      footer: "<p>Hi</p>",
    });
    expect(mergeBrandKitEmail({ brand: "#000000" }, { brand: null })).toBeNull();
  });

  test("the survey-email switch is kept off, and null turns it back on", () => {
    expect(mergeBrandKitEmail({ brand: "#000000" }, { styleSurveyEmails: false })).toEqual({
      brand: "#000000",
      styleSurveyEmails: false,
    });
    expect(
      mergeBrandKitEmail({ brand: "#000000", styleSurveyEmails: false }, { styleSurveyEmails: null })
    ).toEqual({ brand: "#000000" });
  });

  test("a null patch resets every field", () => {
    expect(mergeBrandKitEmail({ brand: "#000000", logo: { type: "none" } }, null)).toBeNull();
  });
});

describe("getEmailFooterVisibleLength", () => {
  test("counts the text a reader sees, not the markup", () => {
    expect(getEmailFooterVisibleLength('<p><b>Acme</b> <a href="https://acme.com">Inc.</a></p>')).toBe(9);
  });

  test("counts an entity as the one character it shows", () => {
    expect(getEmailFooterVisibleLength("<p>A &amp; B&nbsp;&#169;&#x41;</p>")).toBe(8);
  });

  // As the footer editor's counter counts (ENG-7913): the JS length of its text, no line breaks.
  test("counts as the editor does: line breaks don't count, a character outside the BMP counts two", () => {
    expect(getEmailFooterVisibleLength("<p>Acme</p>\n<p>Inc.<br />\r\nSince</p>")).toBe(13);
    expect(getEmailFooterVisibleLength("<p>😀 &#128512;&#x1F600;</p>")).toBe("😀 😀😀".length);
  });
});
