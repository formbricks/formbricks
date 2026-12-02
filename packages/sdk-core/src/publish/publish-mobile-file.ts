import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Publishes the mobile build for the server to serve (spec section 5, ADR 0066): the file at
 * `/js/sdk/mobile.umd.cjs` and the manifest at `/js/sdk/mobile.json` that mobile shells read first.
 *
 * Build-time only, never part of SDK Core. Everything in the manifest comes from the built file and
 * `package.json`, so nothing a request carries can reach what the shells trust.
 */

export const MOBILE_FILE_NAME = "mobile.umd.cjs";
export const MANIFEST_FILE_NAME = "mobile.json";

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
  // server the manifest came from. The content hash makes the 30-day `/js/*` CDN cache safe: a new file
  // is a new URL.
  const manifest: TMobileManifest = {
    copies: [{ protocol, version, sha256, url: `${MOBILE_FILE_NAME}?v=${sha256.slice(0, 12)}` }],
  };

  await mkdir(outputDir, { recursive: true });
  // The file first: a manifest must never name a file that is not there yet.
  await writeFile(join(outputDir, MOBILE_FILE_NAME), bytes);
  await writeFile(join(outputDir, MANIFEST_FILE_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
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
