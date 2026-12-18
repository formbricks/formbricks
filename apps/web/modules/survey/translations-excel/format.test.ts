import { describe, expect, test } from "vitest";
import {
  formatLanguageHeader,
  getTranslationsFileName,
  hasDefaultMarker,
  parseLanguageHeader,
} from "./format";

describe("parseLanguageHeader", () => {
  test.each([
    ["Arabic (ar-SA)", "Arabic", "ar-SA", false],
    ["Arabic (ar-SA) — default", "Arabic", "ar-SA", true],
    ["German (de) - default", "German", "de", true],
    ["de-DE", "de-DE", "de-DE", false],
    ["Chinese (Simplified) (zh-Hans-CN)", "Chinese (Simplified)", "zh-Hans-CN", false],
  ])("reads %s", (header, name, code, isDefault) => {
    expect(parseLanguageHeader(header)).toEqual({ name, code, isDefault });
  });

  test("rejects a header with no code and a bare marker", () => {
    expect(parseLanguageHeader("Notes")).toBeNull();
    expect(parseLanguageHeader(" — default")).toBeNull();
    expect(parseLanguageHeader("   ")).toBeNull();
  });
});

describe("formatLanguageHeader", () => {
  test("round-trips a name and code, marking the default", () => {
    expect(formatLanguageHeader({ name: "Arabic", code: "ar-SA", isDefault: false })).toBe("Arabic (ar-SA)");
    expect(formatLanguageHeader({ name: "English", code: "en", isDefault: true })).toBe(
      "English (en) — default"
    );
    expect(formatLanguageHeader({ name: "de", code: "de", isDefault: false })).toBe("de");
  });
});

describe("hasDefaultMarker", () => {
  test("accepts the em dash and a plain hyphen", () => {
    expect(hasDefaultMarker("English (en) — default")).toBe(true);
    expect(hasDefaultMarker("English (en) - default")).toBe(true);
    expect(hasDefaultMarker("English (en)")).toBe(false);
  });
});

describe("getTranslationsFileName", () => {
  test("removes characters a file name cannot carry on every platform", () => {
    const name = getTranslationsFileName('Q3: "Arabic"/test?');

    expect(name.endsWith(" - translations.xlsx")).toBe(true);
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });

  test("falls back to a readable name and bounds the length", () => {
    expect(getTranslationsFileName("...")).toBe("survey - translations.xlsx");
    expect(getTranslationsFileName("x".repeat(500)).length).toBeLessThanOrEqual(
      120 + " - translations.xlsx".length
    );
  });
});
