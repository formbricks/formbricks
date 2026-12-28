// @vitest-environment node
import { describe, expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import { getPopupDrawingUrl } from "@/lib/popup-drawing";
import { POPUP_DRAWING_FILE_NAME, PUBLISHED_POPUP_DRAWING_NAME } from "@/publish/publish-popup-drawing";
import { buildPopupDrawingFile } from "@/tests/build";

/**
 * The Pop-up's drawing code is its own file next to the web shell (ADR 0110): `pnpm build`'s first pass
 * writes `dist/popup/index-popup.js` and publishes it as `apps/web/public/js/sdk/web-popup.js`, the
 * name the shell loads, with its content hash as `?v=`, when a Pop-up is about to show.
 */

describe("the Pop-up's drawing file", () => {
  test("is one script that assigns the global the shell reads, under the name the shell loads", async () => {
    const chunk = await buildPopupDrawingFile();

    expect(chunk.fileName).toBe(POPUP_DRAWING_FILE_NAME);
    // Tests build without the hash, which the shell then sends as `dev`.
    expect(getPopupDrawingUrl("")).toBe(`/js/sdk/${PUBLISHED_POPUP_DRAWING_NAME}?v=dev`);
    // Run as a classic script, it leaves on the global what the shell calls (`TPopupDrawing`).
    const page: { formbricksPopupDrawing?: Record<string, unknown> } = {};
    runInNewContext(chunk.code, page);
    expect(typeof page.formbricksPopupDrawing?.renderPopup).toBe("function");
    expect(typeof page.formbricksPopupDrawing?.loadPopupImages).toBe("function");
    expect(chunk.code).not.toMatch(/\beval\s*\(|new\s+Function\s*\(/);
    // None of the web shell comes with it.
    expect(chunk.code).not.toContain("formbricks-js");
  }, 60_000);
});
