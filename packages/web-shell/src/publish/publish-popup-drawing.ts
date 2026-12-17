import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Publishes the Pop-up's drawing code (ADR 0109) under one fixed name, `/js/sdk/web-popup.js`, and
 * returns its content hash, which the shell's pass inlines and loads as `?v=<hash>`, the survey
 * renderer's pattern. Build-time only.
 *
 * The name stays fixed because `/js/*` is cached at the CDN for 30 days: a shell from an earlier build
 * still asks for the same file and gets the newer one, which keeps working for it because the drawing
 * contract only grows (`TPopupDrawing`). A name with the hash in it would 404 for every such shell, and
 * its Pop-ups would silently stop showing until the cache expired. The query still moves with the bytes,
 * so a new shell never gets an older file from a cache.
 */

/** What the drawing pass writes to its own folder under `dist/`, apart from the files copied as they are. */
export const POPUP_DRAWING_DIST_DIR = "popup";
export const POPUP_DRAWING_FILE_NAME = "index-popup.js";
/** The name the server serves it under, beside `web.umd.cjs`. */
export const PUBLISHED_POPUP_DRAWING_NAME = "web-popup.js";
/** A copy an earlier development build published with its hash in the name; removed. */
const HASHED_COPY = /^web-popup-[0-9a-f]{12}\.js$/;

/** The first 12 hex characters of the file's SHA-256: the shell's `?v=` query. */
export const hashPopupDrawing = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 12);

export const publishPopupDrawing = async ({
  builtFile,
  outputDir,
}: {
  builtFile: string;
  /** Where the server serves `/js/sdk/` from. */
  outputDir: string;
}): Promise<string> => {
  // The hash is taken from the same bytes that are served.
  const bytes = await readFile(builtFile);
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, PUBLISHED_POPUP_DRAWING_NAME), bytes);
  for (const name of await readdir(outputDir)) {
    if (HASHED_COPY.test(name)) await rm(join(outputDir, name));
  }
  return hashPopupDrawing(bytes);
};

/** Runs `publishPopupDrawing` once the drawing pass is on disk. Not called by in-memory builds (`write: false`). */
export const publishPopupDrawingPlugin = (outputDir: string): Plugin => ({
  name: "web-shell-publish-popup-drawing",
  apply: "build",
  async writeBundle(outputOptions) {
    if (!outputOptions.dir) throw new Error("The Pop-up drawing build has no output directory");
    await publishPopupDrawing({ builtFile: join(outputOptions.dir, POPUP_DRAWING_FILE_NAME), outputDir });
  },
});
