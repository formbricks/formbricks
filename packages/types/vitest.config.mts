/// <reference types="vitest" />
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // `lintFixtures` (packages/config-oxlint/testing.mjs) writes throwaway `oxlint-fixtures-*/` dirs,
    // some holding `*.test.ts` files, and deletes them while other suites collect (ENG-7783).
    exclude: [...configDefaults.exclude, "**/oxlint-fixtures-*/**"],
    coverage: {
      reporter: ["text", "json", "html", "lcov"],
    },
  },
});
