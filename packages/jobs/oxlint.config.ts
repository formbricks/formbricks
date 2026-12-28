import { defineConfig } from "oxlint";
import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import library from "@formbricks/config-oxlint/library";

export default defineConfig(
  denyWarnings(
    compose(library, {
      rules: {
        "vitest/require-mock-type-parameters": "error",
        // Runtime-only env read in src/connection.ts (and its tests); the bundle leaves process.env
        // lookups to runtime, so REDIS_URL is not a build input and is not declared on a Turbo task.
        "turbo/no-undeclared-env-vars": ["error", { allowList: ["REDIS_URL"] }],
      },
    })
  )
);
