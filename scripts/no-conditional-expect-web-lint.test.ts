import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * apps/web turns `vitest/no-conditional-expect` on path by path (ENG-7405). ENG-7984 turns it on for
 * the tests under `app/api/v3/` and `app/api/internal/`, except six tests directly in
 * `app/api/v3/surveys/` that still have a backlog (ENG-8249). An `expect` inside a `catch` or an `if`
 * can be skipped, so the test passes without asserting anything.
 */

const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));

const SOURCE = `import { expect, test } from "vitest";

test("throws", () => {
  try {
    JSON.parse("{");
  } catch (error) {
    expect(error).toBeInstanceOf(SyntaxError);
  }
});
`;

// The path each fixture sits at and the severity it reports at.
const cases: Record<string, { file: string; severity: "error" | undefined }> = {
  "app/api/v3, nested": { file: "app/api/v3/creatives/no-conditional-expect.test.ts", severity: "error" },
  "app/api/internal, nested": {
    file: "app/api/internal/heic-conversions/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, a subdirectory": {
    file: "app/api/v3/surveys/generate/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, directly in it": {
    file: "app/api/v3/surveys/no-conditional-expect.test.ts",
    severity: "error",
  },
  "app/api/v3/surveys, a backlog file (ENG-8249)": {
    file: "app/api/v3/surveys/schemas.test.ts",
    severity: undefined,
  },
  "app/api/v1 (not yet)": { file: "app/api/v1/no-conditional-expect.test.ts", severity: undefined },
  "modules (not yet)": { file: "modules/survey/no-conditional-expect.test.ts", severity: undefined },
};

let results: Record<string, FixtureDiagnostic[]>;

describe("vitest/no-conditional-expect in apps/web", () => {
  beforeAll(() => {
    results = lintFixtures(
      webDir,
      Object.fromEntries(Object.values(cases).map(({ file }) => [file, SOURCE]))
    );
    // One oxlint run loading apps/web's JS plugins; past vitest's 5s default.
  }, 120_000);

  test.each(Object.keys(cases))("%s", (name) => {
    const diagnostics = results[cases[name].file];
    const finding = diagnostics.find((d) => d.ruleId === "vitest/no-conditional-expect");
    expect(finding?.severity, JSON.stringify(diagnostics)).toBe(cases[name].severity);
  });
});
