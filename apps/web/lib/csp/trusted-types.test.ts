import { afterEach, expect, test, vi } from "vitest";
import { createTrustPolicy } from "./trusted-types";

afterEach(() => vi.unstubAllGlobals());

test("hands back the browser's trusted values, from one policy per name", () => {
  const createPolicy = vi.fn((_name: string, rules: Record<string, (value: string) => string>) => ({
    createHTML: (value: string) => ({ html: rules.createHTML(value) }),
    createScript: (value: string) => ({ script: rules.createScript(value) }),
  }));
  vi.stubGlobal("window", { trustedTypes: { createPolicy } });

  const policy = createTrustPolicy("test");
  expect(policy.html("<p>x</p>")).toEqual({ html: "<p>x</p>" });
  expect(policy.script("run()")).toEqual({ script: "run()" });
  expect(createPolicy).toHaveBeenCalledExactlyOnceWith("test", expect.anything());
});

test("returns the string itself where there are no Trusted Types", () => {
  expect(createTrustPolicy("test").html("<p>x</p>")).toBe("<p>x</p>");
  vi.stubGlobal("window", {});
  expect(createTrustPolicy("test").script("run()")).toBe("run()");
});
