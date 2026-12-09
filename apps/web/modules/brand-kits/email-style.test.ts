import { describe, expect, test } from "vitest";
import { getEmailFooterVisibleLength, mergeBrandKitEmail, toBrandKitEmail } from "./email-style";

const UNSET = {
  logo: null,
  brand: null,
  brandText: null,
  cardBackground: null,
  cardText: null,
  canvasBackground: null,
  canvasText: null,
  footer: null,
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
