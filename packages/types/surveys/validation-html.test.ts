import { parse } from "node-html-parser";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getTextContent, isValidHTML } from "./validation";

// The real parser, wrapped so a test can count how often a label is parsed (ENG-3893).
vi.mock("node-html-parser", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node-html-parser")>();
  return { ...actual, parse: vi.fn<typeof actual.parse>(actual.parse) };
});

const parseSpy = vi.mocked(parse);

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
    // node-html-parser parses this, but its recursive `textContent` overflows the stack.
    const deeplyNested = ` ${"<b>".repeat(5000)}x${"</b>".repeat(5000)} `;

    expect(getTextContent(deeplyNested)).toBe(deeplyNested.trim());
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
