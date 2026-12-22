import { describe, expect, test } from "vitest";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";

/**
 * The SDK loads on every page of every customer site, so its size is held here rather than noticed in
 * review (ENG-3994, ENG-3911). Both bundles are built the way the production build minifies them
 * (UMD, esbuild) and measured gzipped. Raising a budget is a decision: say why in the PR.
 */

/**
 * js-core was ~11.4 KB gz before creatives; creatives may add ~6 KB. Raised from 17 500 for
 * Show when (ENG-4002; ~18.9 KB with the feedback button icons): the shared show-conditions evaluator
 * (~0.9 KB) and the visit store (~0.6 KB) that its visit conditions read. Surveys' own show conditions
 * (ENG-3926) use the same two, so that work adds no second copy. Raised from 19 000 for languages
 * (ENG-4003; ~19.4 KB): the language rule creatives share with `renderWidget` (which now uses it instead
 * of its own copy), picking each text's language and hiding a creative whose survey would be skipped
 * (~0.5 KB). The canonical language table stays in the surveys bundle. Raised from 19 500 when surveys'
 * show conditions landed (ENG-3926/3927; ~20.6 KB): their newer evaluator and visit store replaced the
 * copy above (~0.5 KB), plus the SDK debug reporting (~0.4 KB) and the per-survey check (~0.3 KB).
 * Raised from 21 000 for landing-page attribution (ENG-7430; ~21.1 KB): the visit keeps the UTM
 * parameters it arrived with so a survey on a later page records them (~0.2 KB). The UTM parameter
 * table is the one the renderer reads, shared from `@formbricks/types/visit` rather than copied.
 * Raised from 21 200 for brand kits (ENG-7663; ~21.2 KB): a survey renders its own kit's CSS rather
 * than the Workspace default kit's (~20 B).
 * Raised from 21 300 for ENG-7951 (~21.35 KB): the update queue clears only the attributes a send carried
 * and sends the ones set while it was in flight in a follow-up request, instead of dropping them, and a
 * user switch drops the previous user's queued attributes (~105 B).
 * Raised from 21 400 for ENG-7956 (~21.42 KB): setup starts the workspace-state fetch and the user update
 * together, and identify flushes when the command queue drains instead of after a fixed 500 ms, which
 * needs an early start for callers that cannot wait for the drain (~66 B).
 * Raised from 21 450 for ENG-7954 (~21.64 KB): the SDK keeps the attribute values it last sent
 * successfully and skips unchanged ones, so a host that sets the same attributes on every page load
 * sends one request instead of one per page (~205 B).
 * Raised from 21 700 for ENG-3777 (~21.72 KB): the stored config is parsed once and written only when it
 * changed, the user state's 60 s expiry tick is kept in memory and written on `pagehide`, and logout
 * forces its write (~81 B).
 * Unchanged by Pop-ups (ADR 0108; ~21.75 KB): the old script gains only the rule that skips a creative
 * whose type, Destination kind or way of opening a survey it doesn't know (~35 B), never the Pop-up's
 * drawing code (checked below).
 */
const JS_CORE_MAX_GZIP_BYTES = 21_750;

/**
 * The creatives renderer on its own: `resolve`, `render` and their helpers (about 6 KB gz).
 * Raised from 6 000 for the ENG-3926 evaluator it shares with surveys (~0.3 KB; ~6.15 KB).
 * Raised from 6 250 for Pop-ups (~9.8 KB; at most 10 250 for the project): `renderPopup` with its
 * stylesheet, focus handling and survey slot, `resolvePopups` and `loadPopupImages` (~3.5 KB). Only the web
 * shell and the editor preview carry them.
 * Raised to 10 200 for creatives that open a Pop-up (~10.1 KB, still within the project's 10 250):
 * `resolvePopupOpeners`, which decides which of them show and whether their Pop-up can open (~0.3 KB).
 * Only the web shell carries it; the old script gains nothing (checked above).
 * Raised to the project's 10 250 by the first QA round's fixes (~10.24 KB).
 *
 * Re-scoped to the creatives code every page loads (~7.13 KB), lowered to 7 200 (same 40 B margin, to the
 * next 100). The project's 10 250 was set while the Pop-up's drawing code (`renderPopup` with its
 * stylesheet and focus handling, and `loadPopupImages`) came with every page's script. Since ADR 0110 it
 * loads from `web-popup.js` only on a page that shows a Pop-up, and the web shell's size test holds that
 * file to its own budget. So this measures the renderer without those two modules, and the project's
 * 10 250 still caps it.
 * Raised to 7 300 by the Pop-up UX review (~7.26 KB with main merged, same margin, to the next 100):
 * `resolvePopups` names why it leaves each Pop-up out, for the debug panel (~130 B).
 */
const CREATIVES_MAX_GZIP_BYTES = 7_300;

/** The Pop-up's drawing code, which loads on its own (ADR 0110): left out of the renderer's budget. */
const POPUP_DRAWING_MODULES = /[/\\]popup-(?:render|images)(?:\.ts)?$/;

const buildBundle = async (entry: string, external?: RegExp): Promise<string> => {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    resolve: { alias: { "@": resolve(import.meta.dirname) } },
    build: {
      write: false,
      lib: { entry, name: "bundle", formats: ["umd"], fileName: "bundle" },
      rollupOptions: { external, output: { inlineDynamicImports: true } },
    },
  });
  const [result] = Array.isArray(output) ? output : [output];
  if (!("output" in result)) throw new Error("expected a finished build, not a watcher");
  return result.output.map((chunk) => (chunk.type === "chunk" ? chunk.code : "")).join("");
};

const gzippedSize = async (entry: string): Promise<number> => gzipSync(await buildBundle(entry)).length;

describe("bundle size", () => {
  test("js-core stays within its budget", async () => {
    expect(await gzippedSize(resolve(import.meta.dirname, "index.ts"))).toBeLessThanOrEqual(
      JS_CORE_MAX_GZIP_BYTES
    );
  }, 60_000);

  test("js-core carries none of the Pop-up's drawing code (ADR 0108)", async () => {
    const code = await buildBundle(resolve(import.meta.dirname, "index.ts"));

    // The Pop-up's stylesheet names its root class; the old script draws no Pop-up.
    expect(code).not.toContain("fb-creative-popup");
  }, 60_000);

  test("the creatives renderer every page loads stays within its budget", async () => {
    const creativesEntry = resolve(import.meta.dirname, "../../creatives/src/index.ts");
    const code = await buildBundle(creativesEntry, POPUP_DRAWING_MODULES);

    // The drawing code really is left out, so the budget can't silently measure it again.
    expect(code).not.toContain("fb-creative-popup-fade");
    expect(gzipSync(code).length).toBeLessThanOrEqual(CREATIVES_MAX_GZIP_BYTES);
  }, 60_000);
});
