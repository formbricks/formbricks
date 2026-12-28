// @vitest-environment jsdom
import DOMPurify from "isomorphic-dompurify";
import { describe, expect, test, vi } from "vitest";
// Kept out of `utils.test.ts`, which mocks isomorphic-dompurify away — these cases need
// the real sanitizer to prove what survives it.
import { sanitizeSurveyHtml, stripInlineStyles } from "./utils";

describe("sanitizeSurveyHtml", () => {
  test("leaves a hook another caller added in place", () => {
    const otherHook = vi.fn<() => void>();
    // Added once while sanitizeSurveyHtml runs, so it is the last hook when that call cleans up its own.
    const addOtherHook = vi.fn<() => void>().mockImplementationOnce(() => {
      DOMPurify.addHook("afterSanitizeAttributes", otherHook);
    });
    DOMPurify.addHook("beforeSanitizeElements", addOtherHook);
    try {
      sanitizeSurveyHtml("<p>x</p>");
      DOMPurify.removeHook("beforeSanitizeElements", addOtherHook);
      otherHook.mockClear();
      DOMPurify.sanitize("<p>x</p>");
      expect(otherHook).toHaveBeenCalled();
    } finally {
      DOMPurify.removeAllHooks();
    }
  });

  test("keeps bare text, links and line breaks in one paragraph for headlines and descriptions", () => {
    const html = 'Hello <a href="https://formbricks.com">link</a><br>world';

    const fragment = new DOMParser().parseFromString(sanitizeSurveyHtml(html), "text/html").body;
    const paragraph = fragment.querySelector("p");
    expect(fragment.childNodes).toHaveLength(1);
    expect(paragraph?.firstChild?.textContent).toBe("Hello ");
    expect(paragraph?.querySelector('a[href="https://formbricks.com"]')?.textContent).toBe("link");
    expect(paragraph?.querySelector("a + br")?.nextSibling?.textContent).toBe("world");
  });

  test("wraps inline runs separately around existing blocks without adding empty paragraphs", () => {
    const html = "Before <strong>one</strong><h2>Heading</h2>\n<ul><li>Item</li></ul>After<br>two";

    const fragment = new DOMParser().parseFromString(sanitizeSurveyHtml(html), "text/html").body;
    expect(Array.from(fragment.children, (element) => element.tagName)).toEqual(["P", "H2", "UL", "P"]);
    expect(fragment.firstElementChild?.textContent).toBe("Before one");
    expect(fragment.lastElementChild?.textContent).toBe("Aftertwo");
  });

  test("opens a link pasted as plain text in a new tab", () => {
    const sanitized = sanitizeSurveyHtml('<p>Read the <a href="https://example.com">policy</a></p>');

    expect(sanitized).toContain('target="_blank"');
    expect(sanitized).toContain('rel="noopener noreferrer"');
  });

  test("keeps links that already target a new tab", () => {
    const sanitized = sanitizeSurveyHtml('<a href="https://example.com" target="_blank">Go</a>');

    expect(sanitized).toContain('target="_blank"');
    expect(sanitized).toContain('rel="noopener noreferrer"');
  });

  test("leaves an explicit same-tab target alone", () => {
    const sanitized = sanitizeSurveyHtml('<a href="https://example.com" target="_self">Go</a>');

    expect(sanitized).toContain('target="_self"');
    expect(sanitized).not.toContain("noopener");
  });

  test.each(["_top", "_parent", "some-window"])(
    "opens a link targeting %s in a new tab instead, so it cannot navigate the embedding page",
    (target) => {
      const sanitized = sanitizeSurveyHtml(`<a href="https://example.com" target="${target}">Go</a>`);

      expect(sanitized).toContain('target="_blank"');
      expect(sanitized).toContain('rel="noopener noreferrer"');
      expect(sanitized).not.toContain(`target="${target}"`);
    }
  );

  test("strips inline styles and dangerous markup", () => {
    const sanitized = sanitizeSurveyHtml(
      '<script>alert("x")</script><a href="https://example.com" onclick="alert(1)" style="color:red">Go</a>'
    );

    expect(sanitized).not.toContain("<script");
    expect(sanitized).not.toContain("onclick=");
    expect(sanitized).not.toContain("style=");
  });

  test("returns empty string unchanged", () => {
    expect(sanitizeSurveyHtml("")).toBe("");
  });

  test("drops <style>, images, forms and inputs that the default profile would keep", () => {
    const sanitized = sanitizeSurveyHtml(
      '<style>body{display:none}</style><img src="https://evil.example/x.png"><form action="https://evil.example"><input name="pw"></form><p>kept</p>'
    );

    expect(sanitized).toBe("<p>kept</p>");
  });

  test("drops links that are not http(s), mailto or tel", () => {
    expect(sanitizeSurveyHtml('<a href="javascript:alert(1)">x</a>')).not.toContain("javascript:");
    expect(sanitizeSurveyHtml('<a href="data:text/html,x">x</a>')).not.toContain("data:");
    expect(sanitizeSurveyHtml('<a href="mailto:a@b.co">m</a>')).toContain('href="mailto:a@b.co"');
    expect(sanitizeSurveyHtml('<a href="tel:+123">t</a>')).toContain('href="tel:+123"');
  });

  test.each([
    ["the auto-linker's schemeless web address", "www.example.com/a?b=1"],
    ["an in-page anchor", "#section-2"],
    ["a root-relative path", "/privacy"],
    ["a protocol-relative URL", "//example.com/terms"],
    ["a relative page", "terms.html"],
  ])("keeps %s", (_name, href) => {
    expect(sanitizeSurveyHtml(`<a href="${href}">x</a>`)).toContain(`href="${href}"`);
  });

  // Every spelling of a script or data scheme that a browser would still run must lose its href.
  test.each([
    ["mixed case", "JaVaScRiPt:alert(1)"],
    ["a leading space", " javascript:alert(1)"],
    ["a tab inside the scheme", "java\tscript:alert(1)"],
    ["a newline inside the scheme", "java\nscript:alert(1)"],
    ["a leading control character", "\u0001javascript:alert(1)"],
    ["an entity-encoded letter", "&#106;avascript:alert(1)"],
    ["an entity-encoded colon", "javascript&colon;alert(1)"],
    ["a hex-entity tab", "java&#x09;script:alert(1)"],
    ["vbscript", "vbscript:msgbox(1)"],
    ["a data URL", "data:text/html,<script>alert(1)</script>"],
    ["an uppercase data URL", "DATA:text/html,x"],
    ["another scheme", "ftp://example.com/file"],
  ])("drops a href written with %s", (_name, href) => {
    const sanitized = sanitizeSurveyHtml(`<a href="${href}">x</a>`);
    expect(sanitized).not.toContain("href=");
    expect(sanitized).toContain(">x</a>");
  });

  // Everything the rich-text editor can write (headings, lists, bold/italic/underline, links, nested
  // lists, RTL) must come through untouched, or an author's formatting silently disappears.
  test("keeps the formatting the rich-text editor produces", () => {
    const editorHtml =
      '<h1 class="fb-editor-heading-h1" dir="ltr"><span>Title</span></h1>' +
      '<h2 dir="ltr">Sub</h2>' +
      '<p class="fb-editor-paragraph" dir="rtl"><b><strong class="fb-editor-text-bold">bold</strong></b> <i><em class="fb-editor-text-italic">it</em></i> <u class="fb-editor-text-underline">u</u> <s>s</s> <mark>m</mark><br></p>' +
      '<ul class="fb-editor-list-ul"><li value="1" class="fb-editor-listitem">a</li><li class="fb-editor-nested-listitem"><ul><li value="1">n</li></ul></li></ul>' +
      '<ol start="3" class="fb-editor-list-ol"><li value="3">c</li></ol>' +
      "<blockquote><pre><code>q</code></pre></blockquote>" +
      '<p><a href="https://example.com/a?b=1&amp;c=2" class="fb-editor-link" target="_blank" rel="noopener noreferrer">link</a></p>';

    expect(sanitizeSurveyHtml(editorHtml)).toBe(editorHtml);
  });

  test("does not leak its link handling into later sanitize calls", () => {
    sanitizeSurveyHtml('<a href="https://example.com">Go</a>');

    expect(stripInlineStyles('<a href="https://example.com">Go</a>')).not.toContain("target=");
  });
});
