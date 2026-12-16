import { defineConfig } from "oxlint";
import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import library from "@formbricks/config-oxlint/library";

export default defineConfig(
  denyWarnings(
    compose(library, {
      rules: {
        // S3_ACCESS_KEY and S3_SECRET_KEY are runtime-only reads in src/constants.ts and src/client.ts
        // (left in the bundle for runtime), and PATH is a test-only read. None is a build input.
        "turbo/no-undeclared-env-vars": ["error", { allowList: ["PATH", "S3_ACCESS_KEY", "S3_SECRET_KEY"] }],
        // On ahead of the base backlog: an `expect` in a `catch` or an `if` can be skipped (ENG-7979).
        "vitest/no-conditional-expect": "error",
      },
    })
  )
);
