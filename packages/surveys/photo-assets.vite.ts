import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { type Plugin, build } from "vite";

const require = createRequire(import.meta.url);
const decoderRoot = dirname(require.resolve("libheif-js/package.json"));
const metadataRoot = dirname(require.resolve("exifreader/package.json"));
const decoder = readFileSync(resolve(decoderRoot, "libheif/libheif.js"));
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);
export const heicDecoderFile = `fb-photo-heic-${digest(decoder)}.js`;

/** Hash the emitted worker bytes, including its compiler and metadata-reader dependencies. */
export const getPhotoAssets = async (root: string): Promise<{ workerFile: string; plugin: Plugin }> => {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      emptyOutDir: false,
      lib: {
        entry: resolve(root, "src/lib/photo-optimization/worker.ts"),
        name: "FormbricksPhotoWorker",
        formats: ["iife"],
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const code = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .find((entry) => entry.type === "chunk");
  if (code?.type !== "chunk") throw new Error("Photo worker build produced no JavaScript");
  const workerFile = `fb-photo-worker-${digest(code.code)}.js`;
  const currentFiles = new Set([workerFile, heicDecoderFile, "fb-photo-licenses.txt"]);
  return {
    workerFile,
    plugin: {
      name: "formbricks-photo-assets",
      apply: "build",
      async buildStart() {
        for (const directory of [resolve(root, "dist"), resolve(root, "../../apps/web/public/js")]) {
          const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
          });
          for (const file of files)
            if (file.startsWith("fb-photo-") && !currentFiles.has(file)) await rm(resolve(directory, file));
        }
      },
      generateBundle() {
        this.emitFile({ type: "asset", fileName: workerFile, source: code.code });
        this.emitFile({ type: "asset", fileName: heicDecoderFile, source: decoder });
        const notices = [
          "libheif-js 1.23.7 — unmodified decoder; corresponding source and build scripts: https://github.com/catdad-experiments/libheif-js/tree/1.23.7",
          readFileSync(resolve(decoderRoot, "libheif/LICENSE"), "utf8"),
          "ExifReader 4.58.0 — unmodified composable reader. Source: https://github.com/mattiasw/ExifReader/tree/v4.58.0",
          readFileSync(resolve(metadataRoot, "LICENSE"), "utf8"),
        ].join("\n\n");
        this.emitFile({ type: "asset", fileName: "fb-photo-licenses.txt", source: notices });
      },
    },
  };
};
