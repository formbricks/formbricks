import { defineConfig } from "oxlint";
import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import library from "@formbricks/config-oxlint/library";

export default defineConfig(
  denyWarnings(
    compose(library, {
      rules: {
        // test-only read of process.env.PATH; hashing it in turbo.json is tracked separately (ENG-1682)
        "turbo/no-undeclared-env-vars": ["error", { allowList: ["PATH"] }],
        // On ahead of the base backlog: an `expect` in a `catch` or an `if` can be skipped (ENG-7979).
        "vitest/no-conditional-expect": "error",
      },
    })
  )
);
