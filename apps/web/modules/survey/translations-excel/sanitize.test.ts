import { describe, expect, test } from "vitest";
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

  test("rewrites a link target the way the renderer does", () => {
    const result = rich('<p><a href="https://example.com" target="_top">x</a></p>');

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).toContain('target="_blank"');
    expect(result.value).not.toContain('target="_top"');
  });

  test("does not warn about text that only reads like a style attribute", () => {
    expect(rich("Set style = bold")).toEqual({ value: "Set style = bold", issues: [] });
  });

  test("keeps tagless rich text as the words the respondent should read", () => {
    // The renderer shows a value with no element as plain text, so storing `5 &lt; 10` would show the entity.
    expect(rich("5 < 10")).toEqual({ value: "5 < 10", issues: [] });
    expect(rich("5 < 10 & more")).toEqual({ value: "5 < 10 & more", issues: [] });
  });

  test("leaves entity-encoded markup escaped, so it cannot become markup", () => {
    // `&lt;img&gt;` would become a real image, which the Manage translations reader sanitizes with a
    // different profile and would fetch; the escaped form stays text everywhere.
    expect(rich("&lt;b&gt;bold&lt;/b&gt;")).toEqual({ value: "&lt;b&gt;bold&lt;/b&gt;", issues: [] });
    expect(rich("&lt;img src=x onerror=alert(1)&gt;")).toEqual({
      value: "&lt;img src=x onerror=alert(1)&gt;",
      issues: [],
    });
  });

  test("keeps the words around markup it removed", () => {
    const result = rich("Before <img src=x onerror=alert(1)> after");

    if ("tooLong" in result) throw new Error("unexpected tooLong");
    expect(result.value).toBe("Before  after");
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
