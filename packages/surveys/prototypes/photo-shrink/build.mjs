// PROTOTYPE (ENG-8292). Builds PR #10633's worker the same way its photo-assets.vite.ts does (iife),
// copies the libheif decoder next to it, and records the byte cost of each approach.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, transformWithEsbuild } from "vite";

const root = dirname(new URL(import.meta.url).pathname);
const out = resolve(root, "public");
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);

await build({
  configFile: false,
  logLevel: "warn",
  publicDir: false,
  build: {
    outDir: out,
    emptyOutDir: false,
    lib: { entry: resolve(root, "pr-10633/worker.ts"), name: "FormbricksPhotoWorker", formats: ["iife"], fileName: () => "pr-worker.js" },
  },
});
copyFileSync(resolve(dirname(require.resolve("libheif-js/package.json")), "libheif/libheif.js"), resolve(out, "libheif.js"));

const size = (bytes) => ({ raw: bytes.length, gzip: gzipSync(bytes).length });
// The lean path ships inside the survey bundle, so measure it minified like the bundle would.
const lean = await transformWithEsbuild(readFileSync(resolve(out, "lean.js"), "utf8"), "lean.js", { minify: true });
const leanWorker = await transformWithEsbuild(readFileSync(resolve(out, "lean-worker.js"), "utf8"), "lean-worker.js", { minify: true });
const sizes = {
  lean: { "lean.js (minified, in survey bundle)": size(Buffer.from(lean.code)) },
  leanWorker: { "lean.js + lean-worker.js (minified, in survey bundle)": size(Buffer.concat([Buffer.from(lean.code), Buffer.from(leanWorker.code)])) },
  pr: {
    "pr-worker.js (separate asset)": size(readFileSync(resolve(out, "pr-worker.js"))),
    "libheif.js (separate asset, loaded for HEIC only)": size(readFileSync(resolve(out, "libheif.js"))),
  },
};
writeFileSync(resolve(out, "sizes.json"), JSON.stringify(sizes, null, 2));
console.log(JSON.stringify(sizes, null, 2));
