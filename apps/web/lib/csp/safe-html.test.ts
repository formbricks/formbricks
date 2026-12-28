// @vitest-environment jsdom
import DOMPurify from "dompurify";
import { describe, expect, test, vi } from "vitest";
import { isSafeHtml } from "./safe-html";

describe("isSafeHtml", () => {
  test.each([
    ["rich text", '<p class="x" dir="ltr">Hi <b>there</b> &amp; more</p>'],
    ["a link that opens a new tab", '<a href="https://example.com" target="_blank" rel="noopener">x</a>'],
    ["a self-closed line break", "a<br/>b"],
    ["an inline SVG", '<svg viewBox="0 0 1 1"><path d="M0 0h1"></path></svg>'],
  ])("accepts %s", (_, html) => {
    expect(isSafeHtml(html)).toBe(true);
  });

  test.each([
    // The parser moves a leading script into <head>, out of the part DOMPurify walks by default.
    ["a leading script", "<script>alert(1)</script><p>x</p>"],
    ["a nested script", "<div><script>alert(1)</script></div>"],
    ["an event handler", '<img src="x" onerror="alert(1)">'],
    ["a javascript: link", '<a href="javascript:alert(1)">x</a>'],
    ["a frame with its own document", '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
    [
      "an element named like DOMPurify's own marker",
      "<remove tabindex=1 autofocus onfocus=alert(1)>x</remove>",
    ],
    ["a comment that hides an element from HTML only", "<![CDATA[x><!--]]><img src=x onerror=alert(1)>-->"],
    ["a handler on a table cell", '<tr><td onclick="alert(1)">x</td></tr>'],
    ["a handler on a document element", '<html onclick="alert(1)">'],
    ["text that turns into an element inside an SVG", "<textarea><img src=x onerror=alert(1)></textarea>"],
    ["the same in a select", "<select><img src=x onerror=alert(1)></select>"],
    ["a frame, which body content drops", "<frame tabindex=1 autofocus onfocus=alert(1)>"],
    ["a nested form, which body content drops", "<form><form tabindex=1 autofocus onfocus=alert(1)>"],
    ["the same with a slash after the tag name", "<textarea/><img src=x onerror=alert(1)></textarea>"],
  ])("refuses %s", (_, html) => {
    expect(isSafeHtml(html)).toBe(false);
  });

  test("refuses a style element without parsing it, which would itself break the page's policy", () => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    expect(isSafeHtml("<p>x</p><STYLE>p{color:red}</STYLE>")).toBe(false);
    expect(parse).not.toHaveBeenCalled();
  });

  test("ignores hooks the app has on the shared DOMPurify", () => {
    const allowHandlers = (_: Element, data: { attrName: string; forceKeepAttr?: boolean }) => {
      if (data.attrName === "onerror") data.forceKeepAttr = true;
    };
    DOMPurify.addHook("uponSanitizeAttribute", allowHandlers);
    try {
      expect(DOMPurify.sanitize('<img src="x" onerror="alert(1)">')).toContain("onerror");
      expect(isSafeHtml('<img src="x" onerror="alert(1)">')).toBe(false);
    } finally {
      DOMPurify.removeHook("uponSanitizeAttribute", allowHandlers);
    }
  });
});
