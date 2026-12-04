/// <reference types="vitest" />
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // `lintFixtures` (packages/config-oxlint/testing.mjs) writes throwaway `oxlint-fixtures-*/` dirs,
    // some holding `*.test.ts` files, and deletes them while other suites collect (ENG-7783).
    // scripts/sonar-parity-lint.test.ts writes and deletes this one at the package root the same way.
    exclude: [...configDefaults.exclude, "**/oxlint-fixtures-*/**", "sonar-parity-fixture.test.ts"],
    coverage: {
      reporter: ["text", "json", "html", "lcov"],
    },
  },
});
