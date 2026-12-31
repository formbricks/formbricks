import { describe, expect, test } from "vitest";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { sanitizeTranslationCell } from "./sanitize";

const rich = (raw: string, allowExternalUrls = true) =>
  sanitizeTranslationCell({ raw, isRichText: true, allowExternalUrls });

describe("sanitizeTranslationCell", () => {
  test("keeps the survey renderer's formatting and canonicalizes links", () => {
    const result = rich('<p>Read <u>terms</u> <a href="mailto:hi@example.com">mail</a></p>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).toContain("<u>terms</u>");
    expect(result.value).toContain('href="mailto:hi@example.com"');
    expect(result.value).toContain('rel="noopener noreferrer"');
    expect(result.issues).toEqual([]);
  });

  test("keeps a translated inline link inline in storage", () => {
    const result = rich('Read <a href="https://example.com">more</a>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).toContain('target="_blank"');
    expect(result.value).not.toContain("<p>");
  });

  test("rewrites a link target the way the renderer does", () => {
    const result = rich('<p><a href="https://example.com" target="_top">x</a></p>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).toContain('target="_blank"');
    expect(result.value).not.toContain('target="_top"');
  });

  test("does not warn about text that only reads like a style attribute", () => {
    const result = rich("Set style = bold");

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(getTextContent(result.value)).toBe("Set style = bold");
    expect(result.issues).toEqual([]);
  });

  test("leaves an empty or blank rich-text cell empty, with no warning", () => {
    // DOMPurify parses an empty input as an empty comment and lists it as removed; an empty cell must not
    // turn that into "formatting removed".
    expect(rich("")).toEqual({ value: "", issues: [] });
    expect(rich("   ")).toEqual({ value: "", issues: [] });
    expect(sanitizeTranslationCell({ raw: "", isRichText: false, allowExternalUrls: true })).toEqual({
      value: "",
      issues: [],
    });
  });

  test("keeps escaped markup escaped even where the HTML parser misses the tag", () => {
    // A browser reads `<svg/onload=…>` as an element; the escaped form must never become one.
    for (const raw of ["&lt;svg/onload=alert(1)&gt;", "&lt;img/src=x/onerror=alert(1)&gt;"]) {
      const result = rich(raw);
      if ("tooLong" in result) throw new Error("unexpected tooLong");
      expect(result.value).not.toMatch(/<(svg|img)/i);
      expect(getTextContent(result.value)).toBe(raw.replaceAll("&lt;", "<").replaceAll("&gt;", ">"));
    }
  });

  test("keeps tagless rich text as the characters the respondent should read", () => {
    // Plain words stay plain: the renderer shows them as text, and the entities never reach it.
    expect(rich("5 < 10")).toEqual({ value: "5 < 10", issues: [] });
    expect(rich("5 < 10 & more")).toEqual({ value: "5 < 10 & more", issues: [] });
  });

  test("keeps entity-encoded markup literal, so it cannot become markup", () => {
    // `&lt;img&gt;` would become a real image, which the Manage translations reader sanitizes with a
    // different profile and would fetch; inside a paragraph the escaped form stays the text it was.
    const bold = rich("&lt;b&gt;bold&lt;/b&gt;");
    if ("tooLong" in bold) throw new Error("unexpected tooLong");
    // Wrapped, not decoded: the renderer shows the literal markup the translator wrote.
    expect(bold.value).toBe("<p>&lt;b&gt;bold&lt;/b&gt;</p>");
    expect(getTextContent(bold.value)).toBe("<b>bold</b>");
    expect(bold.issues).toEqual([]);

    const image = rich("&lt;img src=x onerror=alert(1)&gt;");
    if ("tooLong" in image) throw new Error("unexpected tooLong");
    expect(image.value).not.toContain("<img");
    expect(getTextContent(image.value)).toBe("<img src=x onerror=alert(1)>");
  });

  test("does not warn about the editor's own inline style", () => {
    const result = rich('<p><span style="white-space: pre-wrap;">x</span></p>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.issues).toEqual([]);
  });

  test("wraps text whose character references would read differently in the two readers", () => {
    const result = rich("Use &amp;copy;");

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    // Both readers show the reference the translator wrote, not © in one and &copy; in the other.
    expect(result.value).toBe("<p>Use &amp;copy;</p>");
    expect(getTextContent(result.value)).toBe("Use &copy;");
  });

  test("keeps the words around markup it removed", () => {
    const result = rich("Before <img src=x onerror=alert(1)> after");

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(getTextContent(result.value)).toBe("Before  after");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "formatting_stripped" }));
  });

  test("reports a leading script the parser would otherwise move into the head", () => {
    const result = rich("<script>alert(1)</script><p>Hi</p>");

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).not.toContain("<script>");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "script_stripped" }));
  });

  test("refuses a cell past the import's tag budget before parsing", () => {
    expect(rich("<i>".repeat(501))).toEqual({ tooLong: true });
  });

  test("strips an unsafe link and says so", () => {
    const result = rich('<p><a href="javascript:alert(1)">x</a></p>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).not.toContain("javascript:");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "link_stripped",
        params: expect.objectContaining({ attribute: "href" }),
      })
    );
  });

  test("strips links on a plan that disallows external URLs", () => {
    const result = rich('<p><a href="https://example.com">x</a></p>', false);

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).not.toContain("<a");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "link_stripped",
        params: expect.objectContaining({ reason: "external_urls_not_allowed" }),
      })
    );
  });
});
