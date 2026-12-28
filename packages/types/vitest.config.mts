/// <reference types="vitest" />
import { configDefaults, defineConfig } from "vitest/config";
import { FIXTURE_DIR_EXCLUDE } from "@formbricks/config-oxlint/fixture-dirs";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // Lint tests write throwaway `*.test.ts` fixtures here (@formbricks/config-oxlint/fixture-dirs).
    exclude: [...configDefaults.exclude, FIXTURE_DIR_EXCLUDE],
    coverage: {
      reporter: ["text", "json", "html", "lcov"],
      exclude: ["**/__mocks__/**"],
    },
  },
});
