import { describe, expect, test, vi } from "vitest";
import { withoutTrailingSlashes } from "./url";

describe("withoutTrailingSlashes", () => {
  test("drops every trailing slash and nothing else", () => {
    expect(withoutTrailingSlashes("https://app.example.com///")).toBe("https://app.example.com");
    expect(withoutTrailingSlashes("https://app.example.com/a/b")).toBe("https://app.example.com/a/b");
    expect(withoutTrailingSlashes("///")).toBe("");
  });

  test("runs no regex, which would retry at every slash of a run that does not end the string", () => {
    const input = `${"/".repeat(1_000)}x`;
    // Every regex method of a string goes through `exec`.
    const exec = vi.spyOn(RegExp.prototype, "exec");
    let result: string;
    let regexRuns: number;
    try {
      result = withoutTrailingSlashes(input);
      regexRuns = exec.mock.calls.length;
    } finally {
      exec.mockRestore();
    }

    expect(result).toBe(input);
    expect(regexRuns).toBe(0);
  });
});
