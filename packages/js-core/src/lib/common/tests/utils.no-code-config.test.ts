import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { evaluateNoCodeConfigClick, getIsDebug, getSecureRandom } from "@/lib/common/utils";
import type { TWorkspaceStateActionClass } from "@/types/config";

describe("utils.ts", () => {
  // ---------------------------------------------------------------------------------
  // evaluateNoCodeConfigClick
  // ---------------------------------------------------------------------------------
  describe("evaluateNoCodeConfigClick()", () => {
    test("returns false if type is not click", () => {
      const targetElement = document.createElement("div");

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "pageView",
          urlFilters: [],
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(false);
    });

    test("returns false if innerHtml does not match", () => {
      const targetElement = document.createElement("div");
      targetElement.innerHTML = "Test";

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: {
            innerHtml: "Testing",
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(false);
    });

    test("returns true if cssSelector matches", () => {
      const targetElement = document.createElement("div");
      const cssSelector = ".test";
      targetElement.className = "test";

      targetElement.matches = vi.fn(() => true);

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: {
            cssSelector,
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(true);
    });

    test("returns false if cssSelector does not match", () => {
      const targetElement = document.createElement("div");
      const cssSelector = ".test";
      targetElement.className = "other";

      targetElement.matches = vi.fn(() => false);
      targetElement.closest = vi.fn(() => null); // no ancestor matches either

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: {
            cssSelector,
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(false);
    });

    test("returns false if neither innerHtml nor cssSelector is provided", () => {
      const targetElement = document.createElement("div");

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: {},
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(false);
    });

    test("returns false if urlFilters do not match", () => {
      const targetElement = document.createElement("div");
      targetElement.innerHTML = "Test";

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [
            {
              value: "https://example.com/other",
              rule: "exactMatch",
            },
          ],
          elementSelector: {
            innerHtml: "Test",
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(false);
    });

    test("returns true if both innerHtml and urlFilters match", () => {
      const targetElement = document.createElement("div");
      targetElement.innerHTML = "Test";

      // mock window.location.href
      vi.stubGlobal("window", {
        location: {
          href: "https://example.com/path",
        },
      });

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [
            {
              value: "path",
              rule: "contains",
            },
          ],
          elementSelector: {
            innerHtml: "Test",
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(true);
    });

    // --- Regression tests for nested child click target (issue #7314) ---
    // In this test environment document.createElement() returns a plain mock object,
    // so we set .matches and .closest as vi.fn() — the same pattern used by existing tests.
    // This exercises the exact code path of the fix: matches() fails → closest() succeeds.

    test("returns true when clicking a child element inside a button matched by cssSelector", () => {
      const button = document.createElement("button");
      const icon = document.createElement("span");

      // Simulate: icon does NOT directly match ".my-btn", but its closest ancestor does
      (icon as unknown as { matches: ReturnType<typeof vi.fn> }).matches = vi.fn(() => false);
      (icon as unknown as { closest: ReturnType<typeof vi.fn> }).closest = vi.fn(() => button);

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: { cssSelector: ".my-btn" },
        },
      };

      // Before fix: matches() → false → returns false (bug)
      // After fix:  matches() → false → closest() → button → returns true (correct)
      const result = evaluateNoCodeConfigClick(icon, action);
      expect(result).toBe(true);
    });

    test("returns false when clicking a child element with no matching ancestor", () => {
      const other = document.createElement("div");

      // Simulate: element doesn't match, and no ancestor matches either
      (other as unknown as { matches: ReturnType<typeof vi.fn> }).matches = vi.fn(() => false);
      (other as unknown as { closest: ReturnType<typeof vi.fn> }).closest = vi.fn(() => null);

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: { cssSelector: ".my-btn" },
        },
      };

      const result = evaluateNoCodeConfigClick(other, action);
      expect(result).toBe(false);
    });

    test("uses direct target (not closest) when target directly matches cssSelector", () => {
      const button = document.createElement("button");

      // Simulate: click on the button itself — matches() succeeds, closest() should NOT be called
      (button as unknown as { matches: ReturnType<typeof vi.fn> }).matches = vi.fn(() => true);
      const closestSpy = vi.fn();
      (button as unknown as { closest: ReturnType<typeof vi.fn> }).closest = closestSpy;

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: { cssSelector: ".my-btn" },
        },
      };

      const result = evaluateNoCodeConfigClick(button, action);
      expect(result).toBe(true);
      expect(closestSpy).not.toHaveBeenCalled(); // closest() is only a fallback
    });

    test("handles multiple cssSelectors correctly", () => {
      const targetElement = document.createElement("div");
      targetElement.className = "test other";

      targetElement.matches = vi.fn((selector) => {
        return selector === ".test" || selector === ".other" || selector === ".test .other";
      });
      targetElement.closest = vi.fn(() => null); // not needed but consistent with mock environment

      const action: TWorkspaceStateActionClass = {
        id: "clabc123abc",
        name: "Test Action",
        type: "noCode",
        key: null,
        noCodeConfig: {
          type: "click",
          urlFilters: [],
          elementSelector: {
            cssSelector: ".test .other",
          },
        },
      };

      const result = evaluateNoCodeConfigClick(targetElement, action);
      expect(result).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------------
  // getIsDebug
  // ---------------------------------------------------------------------------------
  describe("getIsDebug()", () => {
    beforeEach(() => {
      // Reset window.location.search before each test
      Object.defineProperty(window, "location", {
        value: { search: "" },
        writable: true,
      });
      // Node 25 and later have a global sessionStorage, so a flag one test stores is visible to the next.
      (globalThis as { sessionStorage?: Storage }).sessionStorage?.clear();
    });

    test("returns true if debug parameter is set", () => {
      Object.defineProperty(window, "location", {
        value: { search: "?formbricksDebug=true" },
        writable: true,
      });
      expect(getIsDebug()).toBe(true);
    });

    test("returns false if debug parameter is not set", () => {
      Object.defineProperty(window, "location", {
        value: { search: "?otherParam=value" },
        writable: true,
      });
      expect(getIsDebug()).toBe(false);
    });

    test("returns false if search string is empty", () => {
      Object.defineProperty(window, "location", {
        value: { search: "" },
        writable: true,
      });
      expect(getIsDebug()).toBe(false);
    });

    test("returns false if search string is just '?'", () => {
      Object.defineProperty(window, "location", {
        value: { search: "?" },
        writable: true,
      });
      expect(getIsDebug()).toBe(false);
    });

    describe("stays on for the tab", () => {
      const setSearch = (search: string) =>
        Object.defineProperty(window, "location", { value: { search }, writable: true });
      let stored: Map<string, string>;
      // Node 25 and later define a global sessionStorage; older Node has none.
      const nodeSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");

      beforeEach(() => {
        stored = new Map();
        vi.stubGlobal("sessionStorage", {
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => stored.set(key, value),
          removeItem: (key: string) => stored.delete(key),
        });
      });

      afterEach(() => {
        // Other suites see the runtime's own sessionStorage, or none.
        delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
        if (nodeSessionStorage) Object.defineProperty(globalThis, "sessionStorage", nodeSessionStorage);
      });

      test("the next page load stays in debug mode without the parameter", () => {
        setSearch("?formbricksDebug=true");
        expect(getIsDebug()).toBe(true);

        setSearch("");
        expect(getIsDebug()).toBe(true);
      });

      test("?formbricksDebug=false turns it off for the tab", () => {
        setSearch("?formbricksDebug=true");
        getIsDebug();

        setSearch("?formbricksDebug=false");
        expect(getIsDebug()).toBe(false);

        setSearch("");
        expect(getIsDebug()).toBe(false);
      });

      test("with storage blocked, only the URL counts", () => {
        vi.stubGlobal("sessionStorage", {
          getItem: () => {
            throw new Error("SecurityError");
          },
          setItem: () => {
            throw new Error("SecurityError");
          },
          removeItem: () => {
            throw new Error("SecurityError");
          },
        });

        setSearch("?formbricksDebug=true");
        expect(getIsDebug()).toBe(true);
        setSearch("");
        expect(getIsDebug()).toBe(false);
      });
    });
  });

  // ---------------------------------------------------------------------------------
  // getSecureRandom
  // ---------------------------------------------------------------------------------
  describe("getSecureRandom()", () => {
    test("returns a number between 0 and 1", () => {
      const result = getSecureRandom();
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThan(1);
    });

    test("returns different values on subsequent calls", () => {
      const result1 = getSecureRandom();
      const result2 = getSecureRandom();
      expect(result1).not.toBe(result2);
    });

    test("uses crypto.getRandomValues", () => {
      const mockGetRandomValues = vi.spyOn(crypto, "getRandomValues");
      getSecureRandom();
      expect(mockGetRandomValues).toHaveBeenCalled();
      mockGetRandomValues.mockRestore();
    });
  });
});
