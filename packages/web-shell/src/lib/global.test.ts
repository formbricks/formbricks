import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { claimFormbricksGlobal } from "@/lib/global";

// Who owns `window.formbricks` when two Formbricks scripts load on one page (ADR 0072). The whole-file
// version with the real old JS Core is `src/both-scripts.test.ts`.

const shellApi = { setup: () => Promise.resolve() };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("claimFormbricksGlobal", () => {
  test("on a free page, the web shell's API becomes window.formbricks", () => {
    const page: Record<string, unknown> = {};

    expect(claimFormbricksGlobal(page, () => shellApi)).toBe(shellApi);
    expect(page.formbricks).toBe(shellApi);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test("a later write is ignored with one warning, and never throws, even in strict mode", () => {
    const page: Record<string, unknown> = {};
    claimFormbricksGlobal(page, () => shellApi);
    const oldJsCore = { setup: () => Promise.resolve() };

    // Test files are ES modules, so this assignment runs in strict mode.
    expect(() => {
      page.formbricks = oldJsCore;
      page.formbricks = oldJsCore;
    }).not.toThrow();

    expect(page.formbricks).toBe(shellApi);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("tried to replace window.formbricks"));
  });

  test("its own UMD wrapper writing the same API again is no conflict", () => {
    const page: Record<string, unknown> = {};
    const api = claimFormbricksGlobal(page, () => shellApi);

    page.formbricks = api;

    expect(console.warn).not.toHaveBeenCalled();
  });

  test("the property cannot be deleted or redefined to get around it", () => {
    const page: Record<string, unknown> = {};
    claimFormbricksGlobal(page, () => shellApi);

    expect(() => Object.defineProperty(page, "formbricks", { value: {} })).toThrow(TypeError);
    expect(Reflect.deleteProperty(page, "formbricks")).toBe(false);
    expect(page.formbricks).toBe(shellApi);
  });

  test("when another Formbricks script runs already, it warns and builds nothing", () => {
    const oldJsCore = { setup: () => Promise.resolve() };
    const page: Record<string, unknown> = { formbricks: oldJsCore };
    const createApi = vi.fn<Parameters<typeof claimFormbricksGlobal>[1]>(() => shellApi);

    expect(claimFormbricksGlobal(page, createApi)).toBe(oldJsCore);

    expect(createApi).not.toHaveBeenCalled();
    expect(page.formbricks).toBe(oldJsCore);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("already runs on this page"));
  });

  test("an element with id formbricks is no SDK: the web shell still runs", () => {
    const element = document.createElement("div");
    element.id = "formbricks";
    const page: Record<string, unknown> = { formbricks: element };

    expect(claimFormbricksGlobal(page, () => shellApi)).toBe(shellApi);
    expect(page.formbricks).toBe(shellApi);
  });

  test("when the page declared `var formbricks`, it warns and builds nothing, without throwing", () => {
    // A top-level `var` makes a property of the global object that can't be redefined.
    const page: Record<string, unknown> = {};
    Object.defineProperty(page, "formbricks", {
      value: "the page's own",
      writable: true,
      configurable: false,
    });
    const createApi = vi.fn<Parameters<typeof claimFormbricksGlobal>[1]>(() => shellApi);

    expect(() => claimFormbricksGlobal(page, createApi)).not.toThrow();

    expect(createApi).not.toHaveBeenCalled();
    expect(page.formbricks).toBe("the page's own");
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("own window.formbricks can't be replaced")
    );
  });
});
