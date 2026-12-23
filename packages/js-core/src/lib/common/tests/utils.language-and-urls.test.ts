import { describe, expect, test, vi } from "vitest";
import {
  checkUrlMatch,
  getBrowserLanguageCodes,
  getDefaultLanguageCode,
  handleUrlFilters,
  isNowExpired,
  shouldDisplayBasedOnPercentage,
} from "@/lib/common/utils";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { type TActionClassNoCodeConfig, type TActionClassPageUrlRule } from "@/types/survey";

describe("utils.ts", () => {
  // ---------------------------------------------------------------------------------
  // getDefaultLanguageCode
  // ---------------------------------------------------------------------------------
  describe("getDefaultLanguageCode()", () => {
    test("returns code of the language if it is flagged default", () => {
      const survey = {
        languages: [
          {
            language: { code: "en" },
            default: false,
            enabled: true,
          },
          {
            language: { code: "fr" },
            default: true,
            enabled: true,
          },
        ],
      } as unknown as TWorkspaceStateSurvey;
      expect(getDefaultLanguageCode(survey)).toBe("fr");
    });

    test("returns undefined if no default language found", () => {
      const survey = {
        languages: [
          { language: { code: "en" }, default: false, enabled: true },
          { language: { code: "fr" }, default: false, enabled: true },
        ],
      } as unknown as TWorkspaceStateSurvey;
      expect(getDefaultLanguageCode(survey)).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------------
  // getBrowserLanguageCodes
  // ---------------------------------------------------------------------------------
  describe("getBrowserLanguageCodes()", () => {
    const withNavigator = (navigatorValue: unknown, assertion: () => void): void => {
      const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      try {
        Object.defineProperty(globalThis, "navigator", { configurable: true, value: navigatorValue });
        assertion();
      } finally {
        if (originalNavigator) {
          Object.defineProperty(globalThis, "navigator", originalNavigator);
        } else {
          Reflect.deleteProperty(globalThis, "navigator");
        }
      }
    };

    test("returns navigator.languages in preference order, without empty entries", () => {
      withNavigator({ languages: ["de-DE", "", "  ", "en-US"], language: "de-DE" }, () => {
        expect(getBrowserLanguageCodes()).toEqual(["de-DE", "en-US"]);
      });
    });

    test("falls back to navigator.language when navigator.languages is empty", () => {
      withNavigator({ languages: [], language: "fr-FR" }, () => {
        expect(getBrowserLanguageCodes()).toEqual(["fr-FR"]);
      });
    });

    test("falls back to navigator.language when navigator.languages is undefined", () => {
      withNavigator({ language: "fr-FR" }, () => {
        expect(getBrowserLanguageCodes()).toEqual(["fr-FR"]);
      });
    });

    test("ignores a navigator.languages that is not an array", () => {
      withNavigator({ languages: "de-DE", language: "fr-FR" }, () => {
        expect(getBrowserLanguageCodes()).toEqual(["fr-FR"]);
      });
    });

    test("returns nothing when neither is available", () => {
      withNavigator({ language: "" }, () => {
        expect(getBrowserLanguageCodes()).toEqual([]);
      });
      withNavigator({}, () => {
        expect(getBrowserLanguageCodes()).toEqual([]);
      });
    });

    test("returns nothing when navigator is undefined", () => {
      withNavigator(undefined, () => {
        expect(getBrowserLanguageCodes()).toEqual([]);
      });
    });
  });

  // ---------------------------------------------------------------------------------
  // shouldDisplayBasedOnPercentage
  // ---------------------------------------------------------------------------------
  describe("shouldDisplayBasedOnPercentage()", () => {
    test("returns true if random number <= displayPercentage", () => {
      const mockGetRandomValues = vi
        .spyOn(crypto, "getRandomValues")
        .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
          if (array instanceof Uint32Array) {
            array[0] = Math.floor((20 / 100) * 2 ** 32);
            return array;
          }
          return array;
        });
      expect(shouldDisplayBasedOnPercentage(30)).toBe(true);

      mockGetRandomValues.mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        if (array instanceof Uint32Array) {
          array[0] = Math.floor((80 / 100) * 2 ** 32);
          return array;
        }
        return array;
      });
      expect(shouldDisplayBasedOnPercentage(30)).toBe(false);

      mockGetRandomValues.mockRestore();
    });
  });

  // ---------------------------------------------------------------------------------
  // isNowExpired
  // ---------------------------------------------------------------------------------
  describe("isNowExpired()", () => {
    test("returns true if expiration date is in the past", () => {
      const expirationDate = new Date(Date.now() - 1000);
      expect(isNowExpired(expirationDate)).toBe(true);
    });

    test("returns false if expiration date is in the future", () => {
      const expirationDate = new Date(Date.now() + 1000);
      expect(isNowExpired(expirationDate)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------------
  // checkUrlMatch
  // ---------------------------------------------------------------------------------
  describe("checkUrlMatch()", () => {
    test.each([
      ["returns true if url matches", "exactMatch", "https://example.com/path", true],
      ["returns false if url does not match", "exactMatch", "https://example.com/other", false],
      ["returns true if url matches with startsWith rule", "startsWith", "https://example.com", true],
      [
        "returns false if url does not match with startsWith rule",
        "startsWith",
        "https://example.com/other",
        false,
      ],
      ["returns true if url matches with endsWith rule", "endsWith", "path", true],
      ["returns false if url does not match with endsWith rule", "endsWith", "other", false],
      ["returns true if url matches with contains rule", "contains", "path", true],
      ["returns false if url does not match with contains rule", "contains", "other", false],
      ["returns true if url matches with notMatch rule", "notMatch", "https://example.com/other", true],
      [
        "returns false if url does not match with notMatch rule",
        "notMatch",
        "https://example.com/path",
        false,
      ],
      ["returns true if url matches with notContains rule", "notContains", "https://example.com/other", true],
      ["returns false if url does not match with notContains rule", "notContains", "path", false],
    ] satisfies [string, TActionClassPageUrlRule, string, boolean][])(
      "%s",
      (_name, pageUrlRule, pageUrlValue, expected) => {
        expect(checkUrlMatch("https://example.com/path", pageUrlValue, pageUrlRule)).toBe(expected);
      }
    );
  });

  // ---------------------------------------------------------------------------------
  // handleUrlFilters
  // ---------------------------------------------------------------------------------
  describe("handleUrlFilters()", () => {
    test("returns true if url matches with urlFilters", () => {
      const urlFilters = [
        {
          value: "https://example.com/path",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters);
      expect(result).toBe(true);
    });

    test("returns true if urlFilters is empty", () => {
      const urlFilters: TActionClassNoCodeConfig["urlFilters"] = [];

      const result = handleUrlFilters(urlFilters);
      expect(result).toBe(true);
    });

    test("returns false if no urlFilters match", () => {
      const urlFilters = [
        {
          value: "https://example.com/other",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters);
      expect(result).toBe(false);
    });

    test("returns true if any urlFilter matches", () => {
      const urlFilters = [
        {
          value: "https://example.com/other",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "path",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters);
      expect(result).toBe(true);
    });

    test("returns true with OR connector when any urlFilter matches", () => {
      const urlFilters = [
        {
          value: "https://example.com/other",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "path",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "or");
      expect(result).toBe(true);
    });

    test("returns false with OR connector when no urlFilter matches", () => {
      const urlFilters = [
        {
          value: "https://example.com/other",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "different",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "or");
      expect(result).toBe(false);
    });

    test("returns true with AND connector when all urlFilters match", () => {
      const urlFilters = [
        {
          value: "example.com",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "path",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "and");
      expect(result).toBe(true);
    });

    test("returns false with AND connector when not all urlFilters match", () => {
      const urlFilters = [
        {
          value: "example.com",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "different",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "and");
      expect(result).toBe(false);
    });

    test("returns true with AND connector when single filter matches", () => {
      const urlFilters = [
        {
          value: "example.com",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "and");
      expect(result).toBe(true);
    });

    test("returns false with AND connector when single filter does not match", () => {
      const urlFilters = [
        {
          value: "different.com",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const result = handleUrlFilters(urlFilters, "and");
      expect(result).toBe(false);
    });

    test("defaults to OR connector when connector is not specified", () => {
      const urlFilters = [
        {
          value: "https://example.com/other",
          rule: "exactMatch" as unknown as TActionClassPageUrlRule,
        },
        {
          value: "path",
          rule: "contains" as unknown as TActionClassPageUrlRule,
        },
      ];

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const resultWithoutConnector = handleUrlFilters(urlFilters);
      const resultWithOr = handleUrlFilters(urlFilters, "or");

      expect(resultWithoutConnector).toBe(resultWithOr);
      expect(resultWithoutConnector).toBe(true);
    });
  });
});
