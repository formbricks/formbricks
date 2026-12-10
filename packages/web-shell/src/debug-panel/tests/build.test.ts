// @vitest-environment node
import { describe, expect, test } from "vitest";
import { getDebugPanelUrl } from "@/lib/debug-panel";
import { buildDebugPanelFile } from "@/tests/build";

/**
 * The debug panel is its own file next to the web shell: `pnpm build`'s second pass writes
 * `index-debug.js`, which the copy plugin publishes as `apps/web/public/js/sdk/web-debug.js`, the URL the
 * shell loads under `?formbricksDebug=true`.
 */

describe("the debug panel file", () => {
  test("is one self-running script, named for /js/sdk/web-debug.js, with no code built from strings", async () => {
    const chunk = await buildDebugPanelFile();

    expect(chunk.fileName).toBe("index-debug.js");
    expect(chunk.fileName.replace("index", "web")).toBe(getDebugPanelUrl("").split("/").at(-1));
    expect(chunk.code).toMatch(/^\(function\(\)\{/);
    expect(chunk.code).not.toMatch(/\beval\s*\(|new\s+Function\s*\(/);
    // None of the web shell comes with it.
    expect(chunk.code).not.toContain("formbricks-js");
  }, 60_000);
});
