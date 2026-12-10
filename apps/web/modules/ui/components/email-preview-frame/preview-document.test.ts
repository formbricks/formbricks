/**
 * @vitest-environment jsdom
 */
import { describe, expect, test } from "vitest";
import { buildEmailPreviewDocument } from "./preview-document";

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

describe("buildEmailPreviewDocument", () => {
  test("is empty while there is no email, so the frame shows its spinner", () => {
    expect(buildEmailPreviewDocument("", "nonce-1")).toBe("");
  });

  test("keeps the email's markup and table colors but drops scripts and event handlers", () => {
    const doc = parse(
      buildEmailPreviewDocument(
        '<table bgcolor="#f1f5f9"><tr><td><p>Hello</p><img src="x" onerror="alert(1)"></td></tr></table><script>alert(2)</script>',
        "nonce-1"
      )
    );

    expect(doc.body.querySelector("p")?.textContent).toBe("Hello");
    expect(doc.body.querySelector("table")?.getAttribute("bgcolor")).toBe("#f1f5f9");
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.body.querySelector("img")?.hasAttribute("onerror")).toBe(false);
  });

  test("keeps the email's body styles, which carry its canvas background and font", () => {
    const doc = parse(
      buildEmailPreviewDocument(
        '<!DOCTYPE html><html><head><style>:root{color-scheme:only light}</style></head><body style="background-color:#123456;font-family:Georgia, serif" onload="alert(1)"><p>Hello</p><script>alert(2)</script></body></html>',
        "nonce-1"
      )
    );

    expect(doc.body.style.backgroundColor).toBe("rgb(18, 52, 86)");
    expect(doc.body.style.fontFamily).toBe("Georgia, serif");
    expect(doc.body.hasAttribute("onload")).toBe(false);
    expect(doc.body.hasAttribute("inert")).toBe(true);
    expect(doc.body.querySelector("p")?.textContent).toBe("Hello");
    expect(doc.querySelector("script")).toBeNull();
    // Only the preview's own style, with the nonce: the email's head is not carried over.
    expect(doc.head.querySelectorAll("style")).toHaveLength(1);
  });

  test("gives its style the page's CSP nonce, which a srcDoc frame inherits", () => {
    const doc = parse(buildEmailPreviewDocument("<p>Hello</p>", "nonce-1"));

    expect(doc.head.querySelector("style")?.getAttribute("nonce")).toBe("nonce-1");
  });

  test("leaves the nonce off when the page has none", () => {
    const doc = parse(buildEmailPreviewDocument("<p>Hello</p>", undefined));

    expect(doc.head.querySelector("style")?.hasAttribute("nonce")).toBe(false);
  });

  test("makes the email inert, so nothing inside the preview can be focused or clicked", () => {
    const doc = parse(buildEmailPreviewDocument('<a href="https://example.com">Start the survey</a>', "n"));

    expect(doc.body.hasAttribute("inert")).toBe(true);
    expect(doc.body.querySelector("a")?.textContent).toBe("Start the survey");
  });
});
