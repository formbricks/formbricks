import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * apps/web turns `vitest/no-conditional-expect` on path by path (ENG-7405). ENG-7985 turns it on for
 * the tests outside `modules/`, `lib/`, `app/api/v3/` and `app/api/internal/`: the rest of `app/`,
 * `integration/`, `scripts/`, `lingodotdev/` and the root-level tests. An `expect` inside a `catch` or
 * an `if` can be skipped, so the test passes without asserting anything.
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
  "app/api/v1": { file: "app/api/v1/management/no-conditional-expect.test.ts", severity: "error" },
  "app/api/v2": { file: "app/api/v2/no-conditional-expect.test.ts", severity: "error" },
  "app/(app)": { file: "app/(app)/workspaces/no-conditional-expect.test.tsx", severity: "error" },
  "app/lib": { file: "app/lib/api/no-conditional-expect.test.ts", severity: "error" },
  "integration/": { file: "integration/no-conditional-expect.integration.test.ts", severity: "error" },
  "scripts/": { file: "scripts/no-conditional-expect.test.ts", severity: "error" },
  "lingodotdev/": { file: "lingodotdev/no-conditional-expect.test.ts", severity: "error" },
  "root-level test": { file: "no-conditional-expect.test.ts", severity: "error" },
  "app/api/v3 (another piece, ENG-7984)": {
    file: "app/api/v3/creatives/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "app/api/internal (another piece, ENG-7984)": {
    file: "app/api/internal/heic-conversions/no-conditional-expect.test.ts",
    severity: undefined,
  },
  "lib/ (another piece, ENG-7986)": { file: "lib/no-conditional-expect.test.ts", severity: undefined },
  "modules/ (other pieces)": { file: "modules/survey/no-conditional-expect.test.ts", severity: undefined },
  "source file (the rule is test-only)": { file: "app/lib/no-conditional-expect.ts", severity: undefined },
};

let results: Record<string, FixtureDiagnostic[]>;

describe("vitest/no-conditional-expect in the rest of apps/web (ENG-7985)", () => {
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
