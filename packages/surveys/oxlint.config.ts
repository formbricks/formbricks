import { defineConfig } from "oxlint";
import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import cspSafe from "@formbricks/config-oxlint/csp-safe";
import reactHooks from "@formbricks/config-oxlint/react-hooks";

export default defineConfig(
  denyWarnings(
    compose(reactHooks, cspSafe, {
      rules: { "vitest/require-mock-type-parameters": "error" },
      overrides: [
        {
          files: ["vite.config.mts"],
          rules: {
            // Neither is an ambient build input: this package's own scripts set them inline
            // (`BUILD_UMD=true vite build` in `build`, `ANALYZE=true vite build` in `build:analyze`),
            // so declaring them in turbo.json would add nothing to the build hash.
            // Same reasoning as packages/database (WEBAPP_URL) and packages/logger.
            "turbo/no-undeclared-env-vars": ["error", { allowList: ["BUILD_UMD", "ANALYZE"] }],
          },
        },
        {
          // `expect(mock.fn).toHaveBeenCalled()` and `vi.mocked(obj.fn)` pass a method unbound by
          // design. typescript-eslint points tests at the jest/vitest-aware variant, which oxlint does
          // not implement. apps/web, js-core and sdk-core exempt their tests the same way.
          files: ["**/*.test.{ts,tsx}"],
          rules: { "typescript/unbound-method": "off" },
        },
      ],
    })
  )
);
