import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { lintFixtures } from "@formbricks/config-oxlint/testing";

const workspaces = [
  "packages/cache",
  "packages/storage",
  "packages/js-core",
  "packages/logger",
  "packages/surveys",
  "apps/storybook",
  "scripts",
  "apps/web",
];

// Include the last exceptions and a new module that no folder list could cover.
const webFiles = [
  "no-conditional-expect.test.ts",
  "modules/api/v2/organizations/users/no-conditional-expect.test.ts",
  "modules/api/v2/roles/lib/no-conditional-expect.test.ts",
  "modules/ee/knowledge-graphs/lib/no-conditional-expect.integration.test.ts",
  "modules/new-module/no-conditional-expect.test.ts",
];

// An assertion in a catch can silently disappear if the call stops throwing.
const SOURCE = `import { expect, test } from "vitest";

test("throws", () => {
  try {
    JSON.parse("{");
  } catch (error) {
    expect(error).toBeInstanceOf(SyntaxError);
  }
});
`;

describe("vitest/no-conditional-expect", () => {
  // Each oxlint run loads the workspace's JS plugins.
  test.each(workspaces)(
    "%s",
    (workspace) => {
      const dir = fileURLToPath(new URL(`../${workspace}/`, import.meta.url));
      const files = workspace === "apps/web" ? webFiles : ["src/no-conditional-expect.test.ts"];
      const results = lintFixtures(dir, Object.fromEntries(files.map((file) => [file, SOURCE])));
      for (const file of files) {
        expect(results[file], file).toContainEqual(
          expect.objectContaining({ ruleId: "vitest/no-conditional-expect", severity: "error" })
        );
      }
    },
    30_000
  );
});
