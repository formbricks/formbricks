import { describe, expect, test } from "vitest";
import {
  BRAND_KIT_EMAIL_FONTS,
  getEmailFontStack,
  getEmailFooterVisibleLength,
  getHtmlTextOutsideTags,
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

describe("getHtmlTextOutsideTags", () => {
  test("drops every complete tag and keeps the text between them", () => {
    expect(getHtmlTextOutsideTags('<p>Hi <a href="x">there</a></p><br>')).toBe("Hi there");
  });

  test("keeps a '<' that no '>' closes, and a lone '>'", () => {
    expect(getHtmlTextOutsideTags("3 > 2")).toBe("3 > 2");
    expect(getHtmlTextOutsideTags("a <b")).toBe("a <b");
  });

  test("drops from each '<' to the next '>', also on nested and repeated brackets", () => {
    expect(getHtmlTextOutsideTags("<<script>script>")).toBe("script>");
    expect(getHtmlTextOutsideTags("<a<b>c>")).toBe("c>");
    expect(getHtmlTextOutsideTags("x<>y")).toBe("xy");
    expect(getHtmlTextOutsideTags("<p>a</p><<p>>b")).toBe("a>b");
  });
});

describe("getEmailFontStack", () => {
  const SYSTEM_STACK = getEmailFontStack(null);
  const families = (stack: string) => stack.split(",").map((family) => family.trim());

  // A mail client doesn't load web fonts: each named font falls back to its generic family.
  test.each(BRAND_KIT_EMAIL_FONTS)("%s ends in a generic family", (font) => {
    expect(families(getEmailFontStack(font)).at(-1)).toMatch(/^(sans-serif|serif|monospace)$/);
  });

  test("no font chosen, or a value that is not a font key, is the reader's system font", () => {
    expect(families(SYSTEM_STACK)).toEqual(expect.arrayContaining(["-apple-system", "sans-serif"]));
    expect(getEmailFontStack(undefined)).toBe(SYSTEM_STACK);
    expect(getEmailFontStack("system")).toBe(SYSTEM_STACK);
    expect(getEmailFontStack("x; } body { display: none")).toBe(SYSTEM_STACK);
  });

  // The stack goes into a double-quoted `style` attribute.
  test("a family name with a space is single-quoted", () => {
    for (const stack of [SYSTEM_STACK, ...BRAND_KIT_EMAIL_FONTS.map(getEmailFontStack)]) {
      for (const family of families(stack).filter((name) => name.includes(" "))) {
        expect(family).toMatch(/^'[^'"]+'$/);
      }
    }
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
