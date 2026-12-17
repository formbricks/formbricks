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
const virtualId = "virtual:formbricks-photo-assets";
const resolvedId = `\0${virtualId}`;

const buildWorker = async (root: string) => {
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
  const chunks = outputs
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((entry) => entry.type === "chunk");
  const code = chunks[0];
  if (!code) throw new Error("Photo worker build produced no JavaScript");
  return {
    code: code.code,
    fileName: `fb-photo-worker-${digest(code.code)}.js`,
    dependencies: chunks.flatMap((chunk) => chunk.moduleIds).filter((id) => !id.startsWith("\0")),
  };
};

/** Hash emitted bytes and expose their current name to each renderer build, including watch rebuilds. */
export const getPhotoAssets = async (
  root: string
): Promise<{ readonly workerFile: string; plugin: Plugin }> => {
  let worker = await buildWorker(root);
  let isBuild = false;
  return {
    get workerFile() {
      return worker.fileName;
    },
    plugin: {
      name: "formbricks-photo-assets",
      configResolved(config) {
        isBuild = config.command === "build";
      },
      resolveId(id) {
        return id === virtualId ? resolvedId : undefined;
      },
      load(id) {
        return id === resolvedId
          ? `export const workerFile = ${JSON.stringify(worker.fileName)};`
          : undefined;
      },
      async buildStart() {
        if (!isBuild) return;
        if (this.meta.watchMode) worker = await buildWorker(root);
        for (const dependency of worker.dependencies) this.addWatchFile(dependency);
        // Concurrent ESM/UMD watchers must retain assets still referenced by the other watcher.
        if (this.meta.watchMode) return;
        const currentFiles = new Set([worker.fileName, heicDecoderFile, "fb-photo-licenses.txt"]);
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
        this.emitFile({ type: "asset", fileName: worker.fileName, source: worker.code });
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
