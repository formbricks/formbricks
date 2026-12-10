import { describe, expect, test } from "vitest";
import {
  BRAND_KIT_EMAIL_FONTS,
  getEmailFontStack,
  getEmailFooterVisibleLength,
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
  font: null,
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

describe("getEmailFontStack", () => {
  // Email-safe fonts only: a mail client doesn't load web fonts, so each stack ends in its generic family.
  test.each([
    ["arial", "Arial, Helvetica, sans-serif"],
    ["helvetica", "Helvetica, Arial, sans-serif"],
    ["verdana", "Verdana, Geneva, sans-serif"],
    ["tahoma", "Tahoma, Verdana, Geneva, sans-serif"],
    ["trebuchet", "'Trebuchet MS', Helvetica, sans-serif"],
    ["georgia", "Georgia, 'Times New Roman', serif"],
    ["times", "'Times New Roman', Times, serif"],
    ["courier", "'Courier New', Courier, monospace"],
  ] as const)("%s is %s", (font, stack) => {
    expect(getEmailFontStack(font)).toBe(stack);
  });

  test("names every font the kit can store", () => {
    expect(BRAND_KIT_EMAIL_FONTS).toHaveLength(8);
  });

  test("no font chosen, or a value that is not a font key, is the system font", () => {
    const systemStack =
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji'";
    expect(getEmailFontStack(null)).toBe(systemStack);
    expect(getEmailFontStack(undefined)).toBe(systemStack);
    expect(getEmailFontStack("system")).toBe(systemStack);
  });
});

describe("toBrandKitEmail font", () => {
  test("keeps a known font key and drops anything else, CSS included", () => {
    expect(toBrandKitEmail({ font: "georgia" }).font).toBe("georgia");
    expect(toBrandKitEmail({ font: "Comic Sans MS" }).font).toBeNull();
    // No font is the system font, so it has no key of its own.
    expect(toBrandKitEmail({ font: "system" }).font).toBeNull();
    expect(toBrandKitEmail({ font: "x; } body { display: none" }).font).toBeNull();
  });
});
