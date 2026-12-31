import { parseDocument } from "htmlparser2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getLegacyTextContent, getTextContent, isValidHTML } from "./validation";

// The real parser, wrapped so a test can count how often a label is parsed (ENG-3893).
vi.mock("htmlparser2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("htmlparser2")>();
  return { ...actual, parseDocument: vi.fn<typeof actual.parseDocument>(actual.parseDocument) };
});

const parseSpy = vi.mocked(parseDocument);

describe("isValidHTML", () => {
  beforeEach(() => {
    parseSpy.mockClear();
  });

  test("detects element markup", () => {
    expect(isValidHTML("<p>Hello</p>")).toBe(true);
    expect(isValidHTML("Hello <b>world</b>")).toBe(true);
  });

  test("treats plain text and lone angle brackets as not HTML", () => {
    expect(isValidHTML("")).toBe(false);
    expect(isValidHTML("How likely are you to recommend us?")).toBe(false);
    expect(isValidHTML("a &lt; b &amp; c")).toBe(false);
    expect(isValidHTML("1 < 2")).toBe(false);
  });

  test("does not parse a string that has no '<'", () => {
    isValidHTML("How likely are you to recommend us? &amp; more");

    expect(parseSpy).not.toHaveBeenCalled();
  });
});

describe("getTextContent", () => {
  beforeEach(() => {
    parseSpy.mockClear();
  });

  test("extracts the text of HTML labels", () => {
    expect(getTextContent("<p>Hello <b>world</b></p>")).toBe("Hello world");
    expect(getTextContent("<p>  </p>")).toBe("");
    expect(getTextContent("<p>Fish &amp; chips</p>")).toBe("Fish & chips");
  });

  test("returns plain text trimmed and unchanged", () => {
    expect(getTextContent("")).toBe("");
    expect(getTextContent("   ")).toBe("");
    expect(getTextContent("  What is your name?  ")).toBe("What is your name?");
    expect(getTextContent("Fish &amp; chips")).toBe("Fish &amp; chips");
    expect(getTextContent("1 < 2")).toBe("1 < 2");
  });

  test("falls back to the trimmed string when text extraction throws", () => {
    // Within the tag budget, so the parser builds this tree, but the recursive text walk overflows the stack.
    const deeplyNested = ` ${"<b>".repeat(5000)}x${"</b>".repeat(5000)} `;

    expect(getTextContent(deeplyNested)).toBe(deeplyNested.trim());
  });

  test("reads a string with more than 10,000 tags as plain text without parsing it", () => {
    const overBudget = `${"<b>".repeat(10_001)}x`;

    expect(isValidHTML(overBudget)).toBe(false);
    expect(getTextContent(overBudget)).toBe(overBudget);
    expect(parseSpy).not.toHaveBeenCalled();

    const atBudget = `${"<b>".repeat(10_000)}x`;
    expect(isValidHTML(atBudget)).toBe(true);
  });

  test("does not parse a plain-text label", () => {
    getTextContent("What is your name?");

    expect(parseSpy).not.toHaveBeenCalled();
  });

  test("parses an HTML label once", () => {
    getTextContent("<p>What is your <b>name</b>?</p>");

    expect(parseSpy).toHaveBeenCalledTimes(1);
  });
});

describe("HTML parsing edge cases", () => {
  test("reads a tag the way a browser does", () => {
    // A browser treats `/` between attributes as whitespace, so this is an element.
    expect(isValidHTML("<svg/onload=alert(1)>")).toBe(true);
    expect(isValidHTML("< p>not a tag")).toBe(false);
    // A stray end tag is still markup, and its text is what follows it.
    expect(isValidHTML("</p>stray close")).toBe(true);
    expect(getTextContent("</p>stray close")).toBe("stray close");
  });

  test("skips comments and keeps raw-text element content as text", () => {
    expect(getTextContent("<p>a<!-- hidden -->b</p>")).toBe("ab");
    expect(getTextContent("<textarea><b>raw</b></textarea>")).toBe("<b>raw</b>");
  });

  test("keeps a line break for each <br> in the legacy text", () => {
    expect(getLegacyTextContent("<p>First<br>Second<br/>Third</p>")).toBe("First\nSecond\nThird");
    expect(getLegacyTextContent("<p>a<!-- c -->b</p>")).toBe("ab");
    // A browser reads `</br>` as a `<br>`.
    expect(getLegacyTextContent("<p>a</br>b</p>")).toBe("a\nb");
  });
});
