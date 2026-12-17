import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Publishes the Pop-up's drawing code (ADR 0109) under its content hash, `/js/sdk/web-popup-<sha12>.js`,
 * as the mobile SDK Core file is published (`packages/sdk-core/src/publish`). Build-time only.
 *
 * The hash is in the file name, not a query: a shell built against another copy asks for a name this
 * server doesn't have and gets 404, so it skips the Pop-up, instead of getting other bytes that the
 * 30-day `/js/*` CDN cache would then keep under its URL.
 */

/** What the drawing pass writes to its own folder under `dist/`, apart from the files copied as they are. */
export const POPUP_DRAWING_DIST_DIR = "popup";
export const POPUP_DRAWING_FILE_NAME = "index-popup.js";
/** A published copy: an earlier hashed one, or the unhashed name the first build used. */
const PUBLISHED_COPY = /^web-popup(-[0-9a-f]{12})?\.js$/;

/** The first 12 hex characters of the file's SHA-256: its name on the server, and the shell's URL. */
export const hashPopupDrawing = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 12);

export const getPublishedPopupDrawingName = (hash: string): string => `web-popup-${hash}.js`;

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
  const fileName = getPublishedPopupDrawingName(hashPopupDrawing(bytes));
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, fileName), bytes);
  // Only the copy this build's shell asks for stays: an older shell's request is a 404, which skips its
  // Pop-up, the same as a failed load.
  for (const name of await readdir(outputDir)) {
    if (name !== fileName && PUBLISHED_COPY.test(name)) await rm(join(outputDir, name));
  }
  return fileName;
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
