import { defineConfig } from "oxlint";
import { compose, denyWarnings } from "@formbricks/config-oxlint/base";
import library from "@formbricks/config-oxlint/library";

export default defineConfig(
  denyWarnings(
    compose(library, {
      rules: {
        // On ahead of the base backlog: an `expect` in a `catch` or an `if` can be skipped (ENG-7979).
        "vitest/no-conditional-expect": "error",
      },
    })
  )
);
