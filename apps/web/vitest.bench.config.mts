import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

/**
 * Micro-benchmarks of pure hot-path functions (ENG-3802), run by `pnpm bench`.
 *
 * Kept apart from the unit config: its setup file mocks the database and React, which a pure
 * function does not need and would only add to what is measured. CI runs these warn-only, base
 * against head, in `.github/workflows/benchmarks.yml`.
 */
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    benchmark: {
      include: ["**/*.bench.ts"],
      exclude: ["node_modules/**", ".next/**"],
    },
  },
});
