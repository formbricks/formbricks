import { describe, expect, test } from "vitest";
import { toEmailBodyEditorHtml } from "./email-body-editor-html";

describe("toEmailBodyEditorHtml", () => {
  test("an empty body seeds an empty editor", () => {
    expect(toEmailBodyEditorHtml("")).toBe("");
  });

  test("an HTML body passes through untouched", () => {
    const body = '<p>Hi <span data-recall-id="payload.name">name</span></p><p><a href="#x">Go</a></p>';
    expect(toEmailBodyEditorHtml(body)).toBe(body);
  });

  test("a plain-text body becomes one paragraph per blank-line block, with line breaks kept", () => {
    expect(toEmailBodyEditorHtml("Hi there,\nthanks.\n\nBest,\nThe team")).toBe(
      "<p>Hi there,<br>thanks.</p><p>Best,<br>The team</p>"
    );
  });

  test("a plain-text body's markup characters are escaped, not read as tags", () => {
    expect(toEmailBodyEditorHtml("1 < 2 & 3 > 2")).toBe("<p>1 &lt; 2 &amp; 3 &gt; 2</p>");
  });

  test("a < before a letter with no > after it is text, not a tag", () => {
    expect(toEmailBodyEditorHtml("a <b without a close")).toBe("<p>a &lt;b without a close</p>");
  });

  test("a > only before the first <letter is text", () => {
    expect(toEmailBodyEditorHtml("x > y <z")).toBe("<p>x &gt; y &lt;z</p>");
  });
});
