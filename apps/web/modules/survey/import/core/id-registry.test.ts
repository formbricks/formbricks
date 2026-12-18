import { describe, expect, test, vi } from "vitest";
import { SurveyImportIdRegistry, findFreeSuffixedName, isObjectMemberName } from "./id-registry";

describe("SurveyImportIdRegistry", () => {
  test("hands out random ids like the editor's, each once", () => {
    const registry = new SurveyImportIdRegistry();

    const ids = Array.from({ length: 50 }, () => registry.next());

    expect(ids.every((id) => /^[a-z0-9]{24,}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(50);
    expect(registry.has(ids[0].toUpperCase())).toBe(true);
  });

  test("draws again past a hidden field id, a reserved id or an Object.prototype name, in any casing", () => {
    const drawn = ["Utm_Source", "USERID", "constructor", "__proto__", "bad id!", "free_id"];
    const registry = new SurveyImportIdRegistry(["utm_source"], () => drawn.shift() ?? "");

    expect(registry.next()).toBe("free_id");
  });

  test("never hands out the same id twice, whatever the generator returns", () => {
    const registry = new SurveyImportIdRegistry([], () => "same");

    expect(registry.next()).toBe("same");
    expect(() => registry.next()).toThrow("found no free element id");
  });
});

describe("findFreeSuffixedName", () => {
  test("fits every candidate to the length, however wide the counter grows", () => {
    const seen: string[] = [];

    const found = findFreeSuffixedName("s".repeat(64), {
      separator: "_x_",
      maxLength: 64,
      maxAttempts: 200,
      isFree: (candidate) => {
        seen.push(candidate);
        return seen.length === 150;
      },
    });

    expect(found).toBe(`${"s".repeat(58)}_x_151`);
    expect(seen.every((candidate) => candidate.length === 64)).toBe(true);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test("gives up after its attempts instead of looping", () => {
    const isFree = vi.fn(() => false);

    expect(findFreeSuffixedName("id", { separator: "_", maxLength: 64, maxAttempts: 5, isFree })).toBeNull();
    expect(isFree).toHaveBeenCalledTimes(5);
  });
});

describe("isObjectMemberName", () => {
  test("matches every Object.prototype member and prototype, in any casing", () => {
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(isObjectMemberName(name.toUpperCase())).toBe(true);
    }
    expect(isObjectMemberName("Prototype")).toBe(true);
    expect(isObjectMemberName("customer_id")).toBe(false);
  });
});
