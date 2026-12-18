/// <reference types="vitest" />
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  build: {
    // One entry per public subpath (ENG-2306). `canonical` and `utils` are entries in their own
    // right so the bare `.` import and the named subpaths resolve to the same chunks — previously
    // `./src/*` handed out the sources alongside `dist/index.js`, so a consumer reaching both
    // carried two copies of the ISO-639 table.
    lib: {
      entry: {
        index: resolve(__dirname, "src/index.ts"),
        canonical: resolve(__dirname, "src/canonical.ts"),
        "extract-keys": resolve(__dirname, "src/extract-keys.ts"),
        "survey-language-match": resolve(__dirname, "src/survey-language-match.ts"),
        "survey-runtime-languages": resolve(__dirname, "src/survey-runtime-languages.ts"),
        utils: resolve(__dirname, "src/utils.ts"),
      },
      formats: ["es", "cjs"],
      fileName: (format, entryName) => `${entryName}.${format === "es" ? "js" : "cjs"}`,
    },
    outDir: "dist",
    emptyOutDir: false,
  },
  test: {
    environment: "node",
    globals: true,
    coverage: {
      reporter: ["text", "json", "html", "lcov"],
    },
  },
});
