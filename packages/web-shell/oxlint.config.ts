import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import cspSafe from "@formbricks/config-oxlint/csp-safe";
import library from "@formbricks/config-oxlint/library";
import { defineConfig } from "oxlint";

export default defineConfig(
  denyWarnings(
    compose(library, cspSafe, {
      rules: { "vitest/require-mock-type-parameters": "error" },
      overrides: [
        {
          files: ["src/**/*.ts"],
          excludeFiles: ["**/*.test.ts", "src/tests/**"],
          rules: { "no-eval": "error", "no-new-func": "error" },
        },
        {
          files: ["**/*.test.ts"],
          rules: {
            // vitest assertions reference methods without invoking them, so no `this` can go astray.
            "typescript/unbound-method": "off",
            // Vitest's asymmetric matchers (`expect.any`, `expect.objectContaining`) are typed `any`.
            "typescript/no-unsafe-assignment": "off",
          },
        },
      ],
    })
  )
);
