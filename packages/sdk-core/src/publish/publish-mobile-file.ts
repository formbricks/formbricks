import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Publishes the mobile build for the server to serve (spec section 5, ADR 0066): the file at
 * `/js/sdk/mobile-<sha12>.umd.cjs` and the manifest at `/js/sdk/mobile.json` that mobile shells read first.
 *
 * Build-time only, never part of SDK Core. Everything in the manifest comes from the built file and
 * `package.json`, so nothing a request carries can reach what the shells trust.
 */

/** What the mobile build writes to `dist/`. */
export const MOBILE_FILE_NAME = "mobile.umd.cjs";
export const MANIFEST_FILE_NAME = "mobile.json";
/** A published copy: an earlier hashed one, or the fixed name copies had before. */
const PUBLISHED_COPY = /^mobile(-[0-9a-f]{12})?\.umd\.cjs$/;

export interface TMobileManifest {
  copies: { protocol: number; version: string; sha256: string; url: string }[];
}

interface TPublishOptions {
  /** The file the mobile build wrote. */
  builtFile: string;
  /** Where the server serves `/js/sdk/` from. */
  outputDir: string;
  version: string;
  protocol: number;
}

export const publishMobileFile = async ({
  builtFile,
  outputDir,
  version,
  protocol,
}: TPublishOptions): Promise<TMobileManifest> => {
  // The hash is taken from the same bytes that are served, never from a second read or a re-encode.
  const bytes = await readFile(builtFile);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  // The URL is relative to the manifest: it resolves under any host and BASE_PATH, and always to the
  // server the manifest came from. The hash is in the file name, not a query: a server that doesn't have
  // this file yet answers 404 (not cached) instead of its old bytes, which the 30-day `/js/*` CDN cache
  // would then keep under the new URL.
  const fileName = `mobile-${sha256.slice(0, 12)}.umd.cjs`;
  const manifest: TMobileManifest = { copies: [{ protocol, version, sha256, url: fileName }] };

  await mkdir(outputDir, { recursive: true });
  // The file first: a manifest must never name a file that is not there yet.
  await writeFile(join(outputDir, fileName), bytes);
  await writeFile(join(outputDir, MANIFEST_FILE_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
  // Then the earlier copies, so the server only has the one the manifest names.
  for (const name of await readdir(outputDir)) {
    if (name !== fileName && PUBLISHED_COPY.test(name)) await rm(join(outputDir, name));
  }
  return manifest;
};

/** Runs `publishMobileFile` once the mobile build is on disk. Not called by in-memory builds (`write: false`). */
export const publishMobileFilePlugin = (options: Omit<TPublishOptions, "builtFile">): Plugin => ({
  name: "sdk-core-publish-mobile-file",
  apply: "build",
  async writeBundle(outputOptions) {
    if (!outputOptions.dir) throw new Error("The mobile build has no output directory");
    await publishMobileFile({ ...options, builtFile: join(outputOptions.dir, MOBILE_FILE_NAME) });
  },
});
